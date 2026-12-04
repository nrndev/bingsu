//! P5.2: turn numbers, money, times, years, ordinals, abbreviations and links into words before text
//! to speech, because Pocket TTS doesn't expand them. English only, like the voices it feeds.

const ONES: [&str; 20] = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
    "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
];
const TENS: [&str; 10] = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/// 0 to 999,999,999,999 in words: 1205 -> "one thousand two hundred five".
pub fn number(n: u64) -> String {
    fn under_1000(n: u64) -> String {
        let mut parts = vec![];
        if n >= 100 {
            parts.push(format!("{} hundred", ONES[(n / 100) as usize]));
        }
        let r = n % 100;
        if r > 0 || n == 0 {
            parts.push(if r < 20 {
                ONES[r as usize].to_string()
            } else if r.is_multiple_of(10) {
                TENS[(r / 10) as usize].to_string()
            } else {
                format!("{}-{}", TENS[(r / 10) as usize], ONES[(r % 10) as usize])
            });
        }
        parts.join(" ")
    }
    if n == 0 {
        return "zero".into();
    }
    let mut parts = vec![];
    for (scale, name) in [(1_000_000_000, "billion"), (1_000_000, "million"), (1_000, "thousand")] {
        if !(n / scale).is_multiple_of(1000) {
            parts.push(format!("{} {name}", under_1000(n / scale % 1000)));
        }
    }
    if !n.is_multiple_of(1000) {
        parts.push(under_1000(n % 1000));
    }
    parts.join(" ")
}

/// Years read in pairs: 1999 -> "nineteen ninety-nine", 2026 -> "twenty twenty-six", 2005 -> "two thousand five".
fn year(n: u64) -> String {
    if (2000..2010).contains(&n) {
        return number(n);
    }
    let (hi, lo) = (n / 100, n % 100);
    match lo {
        0 => format!("{} hundred", number(hi)),
        1..=9 => format!("{} oh {}", number(hi), number(lo)),
        _ => format!("{} {}", number(hi), number(lo)),
    }
}

fn ordinal(n: u64) -> String {
    let words = number(n);
    let (head, last) = match words.rfind([' ', '-']) {
        Some(i) => (&words[..=i], &words[i + 1..]),
        None => ("", words.as_str()),
    };
    let last = match last {
        "one" => "first".to_string(),
        "two" => "second".to_string(),
        "three" => "third".to_string(),
        "five" => "fifth".to_string(),
        "eight" => "eighth".to_string(),
        "nine" => "ninth".to_string(),
        "twelve" => "twelfth".to_string(),
        w if w.ends_with('y') => format!("{}ieth", &w[..w.len() - 1]),
        w => format!("{w}th"),
    };
    format!("{head}{last}")
}

fn digits(s: &str) -> String {
    s.chars().filter_map(|c| c.to_digit(10)).map(|d| ONES[d as usize]).collect::<Vec<_>>().join(" ")
}

/// "3.14" -> "three point one four"; "1,250" -> "one thousand two hundred fifty".
fn decimal(s: &str) -> String {
    let s = s.replace(',', "");
    match s.split_once('.') {
        Some((whole, frac)) if !frac.is_empty() => format!("{} point {}", number(whole.parse().unwrap_or(0)), digits(frac)),
        _ => number(s.trim_end_matches('.').parse().unwrap_or(0)),
    }
}

fn money(symbol: char, amount: &str) -> String {
    let (unit, units, cent, cents) = match symbol {
        '$' => ("dollar", "dollars", "cent", "cents"),
        '€' => ("euro", "euros", "cent", "cents"),
        '£' => ("pound", "pounds", "penny", "pence"),
        '₹' => ("rupee", "rupees", "paisa", "paise"),
        _ => ("", "", "", ""),
    };
    let amount = amount.replace(',', "");
    let (whole, frac) = amount.split_once('.').unwrap_or((&amount, ""));
    let w: u64 = whole.parse().unwrap_or(0);
    let mut out = format!("{} {}", number(w), if w == 1 { unit } else { units });
    let c: u64 = format!("{frac:0<2}")[..2].parse().unwrap_or(0);
    if !frac.is_empty() && c > 0 {
        out += &format!(" and {} {}", number(c), if c == 1 { cent } else { cents });
    }
    out
}

const ABBREVIATIONS: [(&str, &str); 14] = [
    ("Dr.", "Doctor"),
    ("Mr.", "Mister"),
    ("Mrs.", "Missus"),
    ("Ms.", "Miz"),
    ("St.", "Saint"),
    ("Jr.", "Junior"),
    ("e.g.", "for example"),
    ("i.e.", "that is"),
    ("etc.", "et cetera"),
    ("vs.", "versus"),
    ("approx.", "approximately"),
    ("min.", "minutes"),
    ("hr.", "hour"),
    ("No.", "number"),
];

/// Normalizes one whitespace-separated token, keeping its surrounding punctuation.
fn token(t: &str) -> String {
    for (abbr, full) in ABBREVIATIONS {
        if t == abbr {
            return full.to_string();
        }
    }
    // Links: example.com/path -> "example dot com slash path"
    let lower = t.to_lowercase();
    let link = lower.trim_start_matches("https://").trim_start_matches("http://").trim_start_matches("www.");
    let host = link.trim_end_matches(['.', ',', ')', '!', '?']).split('/').next().unwrap_or("");
    let looks_like_link = [".com", ".org", ".net", ".io", ".dev", ".in", ".co", ".ai", ".app"].iter().any(|d| host.ends_with(d));
    if link.len() < lower.len() || looks_like_link {
        let trimmed = link.trim_end_matches(['.', ',', ')', '!', '?']);
        return trimmed.replace('.', " dot ").replace('/', " slash ").replace('-', " dash ").split_whitespace().collect::<Vec<_>>().join(" ");
    }
    let start = t.find(|c: char| c.is_alphanumeric() || "$€£₹".contains(c)).unwrap_or(t.len());
    let end = t.rfind(|c: char| c.is_alphanumeric() || c == '%').map_or(start, |i| i + t[i..].chars().next().unwrap().len_utf8());
    if start >= end {
        return t.to_string();
    }
    let (pre, core, post) = (&t[..start], &t[start..end], &t[end..]);
    let first = core.chars().next().unwrap();
    let is_num = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit() || c == ',' || c == '.') && s.chars().any(|c| c.is_ascii_digit());
    let spoken = if "$€£₹".contains(first) && is_num(&core[first.len_utf8()..]) {
        money(first, &core[first.len_utf8()..])
    } else if let Some(n) = core.strip_suffix('%').filter(|n| is_num(n)) {
        format!("{} percent", decimal(n))
    } else if let Some((h, m)) = core.split_once(':').filter(|(h, m)| h.len() <= 2 && m.len() == 2 && is_num(h) && is_num(m)) {
        let (h, m): (u64, u64) = (h.parse().unwrap_or(0), m.parse().unwrap_or(0));
        match m {
            0 => format!("{} o'clock", number(h)),
            1..=9 => format!("{} oh {}", number(h), number(m)),
            _ => format!("{} {}", number(h), number(m)),
        }
    } else if let Some(n) = ["st", "nd", "rd", "th"].iter().find_map(|s| core.strip_suffix(s)).filter(|n| is_num(n) && !n.contains(['.', ','])) {
        ordinal(n.parse().unwrap_or(0))
    } else if core.len() == 4 && core.chars().all(|c| c.is_ascii_digit()) && (1100..2100).contains(&core.parse::<u64>().unwrap_or(0)) {
        year(core.parse().unwrap_or(0))
    } else if is_num(core) && core.replace([',', '.'], "").len() <= 12 {
        decimal(core)
    } else {
        return t.to_string();
    };
    format!("{pre}{spoken}{post}")
}

pub fn normalize(text: &str) -> String {
    text.split(' ').map(token).collect::<Vec<_>>().join(" ")
}

/// Splits text into sentences for streaming (P5.1), keeping each one's punctuation.
pub fn sentences(text: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    let chars: Vec<char> = text.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        cur.push(c);
        let next_is_space = chars.get(i + 1).is_none_or(|n| n.is_whitespace());
        if matches!(c, '.' | '!' | '?' | '\n') && next_is_space && cur.trim().len() > 1 {
            out.push(cur.trim().to_string());
            cur.clear();
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    // Merge very short pieces into the next, so "Hi." doesn't become its own clip.
    let mut merged: Vec<String> = vec![];
    for s in out {
        match merged.last_mut() {
            Some(last) if last.split_whitespace().count() < 3 => {
                last.push(' ');
                last.push_str(&s);
            }
            _ => merged.push(s),
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers() {
        assert_eq!(number(0), "zero");
        assert_eq!(number(42), "forty-two");
        assert_eq!(number(115), "one hundred fifteen");
        assert_eq!(number(1205), "one thousand two hundred five");
        assert_eq!(number(3_000_000), "three million");
    }

    #[test]
    fn text_is_spoken() {
        assert_eq!(normalize("It costs $12.50 today."), "It costs twelve dollars and fifty cents today.");
        assert_eq!(normalize("Pay ₹500 by 9:05."), "Pay five hundred rupees by nine oh five.");
        assert_eq!(normalize("In 1999 and 2026"), "In nineteen ninety-nine and twenty twenty-six");
        assert_eq!(normalize("The 21st floor, 3rd door"), "The twenty-first floor, third door");
        assert_eq!(normalize("Up 15% from 3.5"), "Up fifteen percent from three point five");
        assert_eq!(normalize("Ask Dr. Rao, e.g. now"), "Ask Doctor Rao, for example now");
        assert_eq!(normalize("See bingsu.dev/notes."), "See bingsu dot dev slash notes");
        assert_eq!(normalize("1,250 people"), "one thousand two hundred fifty people");
        assert_eq!(normalize("Meet at 10:00"), "Meet at ten o'clock");
        assert_eq!(normalize("plain words stay"), "plain words stay");
    }

    #[test]
    fn sentences_split_and_merge() {
        assert_eq!(sentences("Hi. This is the first sentence. And a second one!"), vec!["Hi. This is the first sentence.", "And a second one!"]);
        assert_eq!(sentences("No punctuation at all"), vec!["No punctuation at all"]);
        assert_eq!(sentences("It costs 3.50 today. Fine."), vec!["It costs 3.50 today.", "Fine."]);
    }
}
