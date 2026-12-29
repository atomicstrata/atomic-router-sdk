use atomic_router::async_openai::types::{
    chat::CreateChatCompletionRequest, embeddings::CreateEmbeddingRequest,
};
use futures_util::StreamExt;
use serde_json::json;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let client = atomic_router::from_env("sdk-rust")?;
    let models = client.models().list().await?;
    assert!(models
        .data
        .iter()
        .any(|model| model.id == "gpt-4o-mini-fixture"));
    let req: CreateChatCompletionRequest = serde_json::from_value(json!({
        "model":"gpt-4o-mini-fixture","messages":[{"role":"user","content":"Hello"}]
    }))?;
    let response = client.chat().create(req.clone()).await?;
    assert_eq!(response.usage.unwrap().total_tokens, 60);
    let mut stream = client.chat().create_stream(req).await?;
    let mut text = String::new();
    while let Some(chunk) = stream.next().await {
        for choice in chunk?.choices {
            text.push_str(choice.delta.content.as_deref().unwrap_or_default());
        }
    }
    assert_eq!(text, "fixture response");
    let req: CreateEmbeddingRequest = serde_json::from_value(json!({
        "model":"text-embedding-3-small-fixture","input":["one","two"],"encoding_format":"float"
    }))?;
    assert_eq!(client.embeddings().create(req).await?.data.len(), 2);
    Ok(())
}
