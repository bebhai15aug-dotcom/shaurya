//! Per-model policy, like Freebuff's model catalog: one table for the
//! context window, output limit, compaction share, vision, and the request
//! switches that differ between models.

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ModelPolicy {
    /// Context window in tokens.
    pub context_tokens: u64,
    /// Output limit in tokens.
    pub max_output_tokens: u64,
    /// Share of the context window (percent) used before the Editor compacts.
    pub compaction_share: u8,
    /// The model can look at images.
    pub vision: bool,
    /// Reasoning model: no temperature, reasoning content replayed.
    pub reasoning: bool,
    /// The model takes the `reasoning_effort` request parameter.
    pub reasoning_effort: bool,
    /// The batching guidance helps this model (DeepSeek flash).
    pub batching: bool,
}

const DEFAULT: ModelPolicy = ModelPolicy {
    context_tokens: 64_000,
    max_output_tokens: 8_192,
    compaction_share: 80,
    vision: false,
    reasoning: false,
    reasoning_effort: false,
    batching: false,
};

/// The policy for a model name. The trailing part after the last `/` is
/// matched, so `deepseek/deepseek-v4.1-flash:free` and `deepseek-v4.1-flash`
/// get the same policy.
pub fn policy_for(model: &str) -> ModelPolicy {
    let lower = model.to_lowercase();
    let tail = lower.rsplit('/').next().unwrap_or(&lower).trim();
    let tail = tail.split(':').next().unwrap_or(tail);
    let vision_name = tail.contains("-vl")
        || tail.contains("vl-")
        || tail.contains("vision")
        || tail.contains("omni");

    if tail.contains("deepseek") {
        let reasoning = tail.contains("reasoner") || tail.contains("r1") || tail.contains("thinking");
        return ModelPolicy {
            context_tokens: 128_000,
            max_output_tokens: 8_192,
            compaction_share: 80,
            vision: vision_name,
            reasoning,
            reasoning_effort: false,
            batching: tail.contains("flash"),
        };
    }
    if tail.contains("claude") {
        return ModelPolicy {
            context_tokens: 200_000,
            max_output_tokens: 16_384,
            vision: true,
            ..DEFAULT
        };
    }
    if tail.contains("gemini") {
        return ModelPolicy {
            context_tokens: 1_000_000,
            max_output_tokens: 16_384,
            vision: true,
            ..DEFAULT
        };
    }
    let openai_reasoning = tail.starts_with("o1")
        || tail.starts_with("o3")
        || tail.starts_with("o4")
        || tail.contains("gpt-5")
        || tail.contains("gpt-6")
        || tail.contains("codex");
    if openai_reasoning {
        return ModelPolicy {
            context_tokens: 200_000,
            max_output_tokens: 16_384,
            vision: !tail.contains("codex-mini"),
            reasoning: true,
            reasoning_effort: true,
            ..DEFAULT
        };
    }
    if tail.contains("gpt-4o") || tail.contains("gpt-4.1") || tail.contains("gpt-4.5") {
        return ModelPolicy {
            context_tokens: 128_000,
            max_output_tokens: 16_384,
            vision: true,
            ..DEFAULT
        };
    }
    if tail.contains("grok") {
        return ModelPolicy {
            context_tokens: 131_072,
            max_output_tokens: 16_384,
            vision: tail.contains("grok-2") || tail.contains("grok-3") || tail.contains("grok-4"),
            ..DEFAULT
        };
    }
    if tail.contains("kimi") || tail.contains("moonshot") {
        return ModelPolicy {
            context_tokens: 128_000,
            vision: vision_name,
            ..DEFAULT
        };
    }
    if tail.contains("glm") || tail.contains("chatglm") {
        return ModelPolicy {
            context_tokens: 128_000,
            vision: vision_name,
            ..DEFAULT
        };
    }
    if tail.contains("qwen") {
        return ModelPolicy {
            context_tokens: 128_000,
            vision: vision_name,
            ..DEFAULT
        };
    }
    if tail.contains("llama") || tail.contains("mixtral") || tail.contains("mistral") {
        return ModelPolicy {
            context_tokens: 64_000,
            vision: tail.contains("pixtral") || tail.contains("llava") || tail.contains("maverick"),
            ..DEFAULT
        };
    }
    DEFAULT
}

/// The Editor's context budget in characters (about three characters a
/// token) before the older steps are compacted.
pub fn compaction_chars(model: &str) -> usize {
    let policy = policy_for(model);
    (policy.context_tokens * 3 * policy.compaction_share as u64 / 100) as usize
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deepseek_flash_keeps_its_own_policy() {
        let flash = policy_for("deepseek/deepseek-v4.1-flash:free");
        let plain = policy_for("deepseek-v4.1-flash");
        assert_eq!(flash, plain);
        assert!(flash.batching);
        assert!(!flash.vision);
        assert!(!flash.reasoning);
        assert!(!flash.reasoning_effort);
        assert_eq!(flash.context_tokens, 128_000);
        let reasoner = policy_for("deepseek-reasoner");
        assert!(reasoner.reasoning);
        assert!(!reasoner.batching);
    }

    #[test]
    fn vision_and_reasoning_models_get_their_settings() {
        let gpt5 = policy_for("gpt-5-mini");
        assert!(gpt5.reasoning);
        assert!(gpt5.reasoning_effort);
        assert!(gpt5.vision);
        assert!(!gpt5.batching);
        let claude = policy_for("anthropic/claude-sonnet-4-5");
        assert!(claude.vision);
        assert!(!claude.reasoning);
        assert_eq!(claude.max_output_tokens, 16_384);
        let gemini = policy_for("gemini-2.5-flash");
        assert_eq!(gemini.context_tokens, 1_000_000);
        assert!(gemini.vision);
        let unknown = policy_for("some-local-model");
        assert_eq!(unknown, DEFAULT);
        assert!(compaction_chars("deepseek-v4.1-flash") >= 250_000);
    }
}
