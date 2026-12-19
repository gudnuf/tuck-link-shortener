/// A parsed `shorten <url> [alias]` request. The Worker validates both
/// values, so the bot does not restate its rules.
#[derive(Debug, PartialEq, Eq)]
pub struct Command {
    pub url: String,
    pub alias: Option<String>,
}

/// Finds the first `shorten` word (any case) and takes the next one or two
/// words. Mentions usually start with `nostr:npub...`, so the verb can be
/// anywhere in the note.
pub fn parse(content: &str) -> Option<Command> {
    let mut words = content.split_whitespace();
    words.by_ref().find(|w| w.eq_ignore_ascii_case("shorten"))?;
    let url = words.next()?.to_string();
    let alias = words.next().map(str::to_string);
    Some(Command { url, alias })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_url_and_optional_alias() {
        assert_eq!(
            parse("nostr:npub1abc Shorten https://example.com/a"),
            Some(Command {
                url: "https://example.com/a".into(),
                alias: None
            })
        );
        assert_eq!(
            parse("shorten https://example.com/a  launch\n"),
            Some(Command {
                url: "https://example.com/a".into(),
                alias: Some("launch".into())
            })
        );
    }

    #[test]
    fn ignores_notes_without_a_command() {
        assert_eq!(parse("hello bot"), None);
        assert_eq!(parse("please shorten"), None);
    }
}
