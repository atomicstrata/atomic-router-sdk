//! Server-side Atomic Router configuration for async-openai.
pub use async_openai;
use async_openai::{config::OpenAIConfig, Client};
use reqwest::{header::HeaderMap, redirect::Policy, Url};
use std::{env, time::Duration};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("Invalid Router endpoint, app, or application key")]
    Configuration,
    #[error("Cannot initialize HTTP client")]
    Transport,
}

pub fn from_env(app: &str) -> Result<Client<OpenAIConfig>, Error> {
    client(
        &env::var("AR_RUNTIME_URL").map_err(|_| Error::Configuration)?,
        &env::var("AR_API_KEY").map_err(|_| Error::Configuration)?,
        app,
        Duration::from_secs(60),
    )
}

/// Shared HTTP settings for frameworks supporting a custom reqwest transport.
/// No credentials are stored in the default headers.
pub fn transport(app: &str, timeout: Duration) -> Result<reqwest::Client, Error> {
    if app.is_empty() || !app.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(Error::Configuration);
    }
    let mut headers = HeaderMap::new();
    headers.insert("x-ar-app", app.parse().map_err(|_| Error::Configuration)?);
    reqwest::Client::builder()
        .default_headers(headers)
        .redirect(Policy::none())
        .connect_timeout(timeout)
        .read_timeout(timeout)
        .build()
        .map_err(|_| Error::Transport)
}

pub fn client(
    base: &str,
    key: &str,
    app: &str,
    timeout: Duration,
) -> Result<Client<OpenAIConfig>, Error> {
    let url = Url::parse(base).map_err(|_| Error::Configuration)?;
    let local = url.scheme() == "http"
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(local || url.scheme() == "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.path().trim_end_matches('/').ends_with("/v1")
        || !key.starts_with("ar_")
        || key.len() <= 3
        || !key.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err(Error::Configuration);
    }
    let config = OpenAIConfig::new()
        .with_api_base(url.as_str().trim_end_matches('/'))
        .with_org_id("")
        .with_project_id("")
        .with_api_key(key);
    // async-openai wraps its default executor in OpenAIRetryLayer. Use the
    // same transport directly so one logical call issues one attempt.
    let http = transport(app, timeout)?;
    let service = async_openai::middleware::ReqwestService::new(http.clone());
    Ok(Client::build(http, config).with_http_service(service))
}

#[cfg(test)]
#[tokio::test]
async fn rate_limit_is_returned_on_the_first_attempt() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let router = client(&base, "ar_test", "fixture", Duration::from_secs(2)).unwrap();
    let mut server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut reader = BufReader::new(&mut socket);
        let mut line = String::new();
        loop {
            line.clear();
            assert_ne!(reader.read_line(&mut line).await.unwrap(), 0);
            if line == "\r\n" {
                break;
            }
        }
        socket.write_all(b"HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{\"error\":{\"message\":\"busy\",\"type\":\"rate_limit_error\"}}").await.unwrap();
        drop(socket);
        listener.accept().await.unwrap();
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        let models = router.models();
        tokio::select! {
            result = models.list() => {
                assert!(result.unwrap_err().to_string().contains("busy"));
                server.abort();
            }
            result = &mut server => {
                result.unwrap();
                panic!("unexpected retry");
            }
        }
    })
    .await
    .expect("rate-limit exchange timed out");
}

#[test]
fn rejects_misconfiguration() {
    for base in [
        "http://remote.example/v1",
        "https://user@example.org/v1",
        "https://example.org/v1?token=secret",
    ] {
        assert!(client(base, "ar_test", "fixture", Duration::from_secs(1)).is_err());
    }
}
