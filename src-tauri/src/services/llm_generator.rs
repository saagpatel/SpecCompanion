use crate::errors::AppError;
use crate::models::spec::Requirement;
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
struct ClaudeRequest {
    model: String,
    max_tokens: u32,
    messages: Vec<Message>,
}

#[derive(Serialize)]
struct Message {
    role: String,
    content: String,
}

#[derive(Deserialize)]
struct ClaudeResponse {
    content: Vec<ContentBlock>,
}

#[derive(Deserialize)]
struct ContentBlock {
    text: Option<String>,
}

/// Follows no redirects: one could carry the API key and the requirement to another address.
fn client() -> Result<reqwest::Client, AppError> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(AppError::Http)
}

/// Sends the requirement and the name of the framework, and nothing of the code: a name found in it
/// could be a password in a text or a comment.
pub async fn generate_test_with_llm(
    api_key: &str,
    requirement: &Requirement,
    framework: &str,
) -> Result<String, AppError> {
    let client = client()?;
    let request = claude_request(requirement, framework);

    let response = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .header("content-type", "application/json")
        .json(&request)
        .send()
        .await?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(AppError::General(format!(
            "Claude API error ({}): {}",
            status, body
        )));
    }

    let claude_response: ClaudeResponse = response.json().await?;
    let test_code = claude_response
        .content
        .into_iter()
        .filter_map(|block| block.text)
        .collect::<Vec<_>>()
        .join("\n");

    // Extract code block if wrapped in markdown
    let code = extract_code_block(&test_code).unwrap_or(test_code);
    Ok(code)
}

/// Everything the body of a request holds.
fn claude_request(requirement: &Requirement, framework: &str) -> ClaudeRequest {
    ClaudeRequest {
        model: "claude-sonnet-4-6".to_string(),
        max_tokens: 2048,
        messages: vec![Message {
            role: "user".to_string(),
            content: build_prompt(requirement, framework),
        }],
    }
}

fn build_prompt(requirement: &Requirement, framework: &str) -> String {
    let framework_info = match framework {
        "jest" => "Jest (JavaScript/TypeScript testing framework). Use describe/it/expect syntax.",
        "pytest" => "pytest (Python testing framework). Use class/def test_ patterns with assert statements.",
        _ => "Unknown framework",
    };

    format!(
        r#"Generate a test for the following requirement. Output ONLY the test code, no explanations.

Requirement: {}
Requirement-ID: {}
Section: {}
Type: {}
Priority: {}

Test framework: {}

Generate a comprehensive test that:
1. Has clear arrange/act/assert structure
2. Includes meaningful assertions (not just placeholders)
3. Has an exact traceability comment `Requirement-ID: {}`
4. Covers the main happy path and at least one edge case
5. Uses realistic mock data where needed"#,
        requirement.description,
        requirement.id,
        requirement.section,
        requirement.req_type,
        requirement.priority,
        framework_info,
        requirement.id
    )
}

fn extract_code_block(text: &str) -> Option<String> {
    // Try to find ```typescript, ```javascript, ```python, or generic ``` blocks
    let patterns = [
        "```typescript",
        "```javascript",
        "```python",
        "```js",
        "```ts",
        "```py",
        "```",
    ];
    for pattern in patterns {
        if let Some(start) = text.find(pattern) {
            let code_start = start + pattern.len();
            // Skip to next line
            let code_start = text[code_start..].find('\n').map(|i| code_start + i + 1)?;
            let code_end = text[code_start..].find("```").map(|i| code_start + i)?;
            return Some(text[code_start..code_end].trim().to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// Settings tells people what a request holds. Change that text first, then this one.
    #[test]
    fn a_request_holds_what_settings_says_and_no_more() {
        let requirement = Requirement {
            id: "ID".into(),
            spec_id: "NOT-SENT-1".into(),
            section: "SECTION".into(),
            description: "DESCRIPTION".into(),
            req_type: "TYPE".into(),
            priority: "PRIORITY".into(),
            content_fingerprint: "NOT-SENT-2".into(),
            source_line_start: 1,
            source_line_end: 2,
        };
        for (framework, named) in [
            (
                "jest",
                "Jest (JavaScript/TypeScript testing framework). Use describe/it/expect syntax.",
            ),
            (
                "pytest",
                "pytest (Python testing framework). Use class/def test_ patterns with assert statements.",
            ),
        ] {
            let prompt = format!(
                r#"Generate a test for the following requirement. Output ONLY the test code, no explanations.

Requirement: DESCRIPTION
Requirement-ID: ID
Section: SECTION
Type: TYPE
Priority: PRIORITY

Test framework: {named}

Generate a comprehensive test that:
1. Has clear arrange/act/assert structure
2. Includes meaningful assertions (not just placeholders)
3. Has an exact traceability comment `Requirement-ID: ID`
4. Covers the main happy path and at least one edge case
5. Uses realistic mock data where needed"#
            );

            assert_eq!(
                serde_json::to_value(claude_request(&requirement, framework)).unwrap(),
                serde_json::json!({
                    "model": "claude-sonnet-4-6",
                    "max_tokens": 2048,
                    "messages": [{ "role": "user", "content": prompt }],
                }),
                "{framework}"
            );
        }
    }

    #[tokio::test]
    async fn the_key_does_not_follow_a_redirect() {
        let elsewhere = TcpListener::bind("127.0.0.1:0").unwrap();
        elsewhere.set_nonblocking(true).unwrap();
        let target = elsewhere.local_addr().unwrap();
        let api = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = api.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut visitor, _) = api.accept().unwrap();
            let _ = visitor.read(&mut [0; 4096]).unwrap();
            write!(
                visitor,
                "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{target}/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
        });

        let answer = client()
            .unwrap()
            .post(format!("http://{address}/"))
            .header("x-api-key", "test-key")
            .body("requirement")
            .send()
            .await
            .unwrap();

        server.join().unwrap();
        assert_eq!(answer.status().as_u16(), 307);
        assert!(
            elsewhere.accept().is_err(),
            "the other address was contacted"
        );
    }
}
