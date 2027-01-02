//! Which of the videos a search found is surely the song a line means. A title there is written in parts, "Paper Boats
//! Video Song | Harbor | Mira Vale, Oro Lind", in any order and with words that only say what sort of video it is.

use std::sync::LazyLock;

use regex::Regex;

use super::matching::{albums_of, apart, artist_keys, is_live, letters_only, loose, strict, without_film};
use super::queries::ImportSong;

/// Seconds between a line and the same recording there.
const SAME_S: f64 = 5.0;
/// A label's video of the song may begin or end with a scene of its film.
const WITH_SCENE_S: f64 = 15.0;

/// What YouTube calls the channels it makes for artists: "Mira Vale - Topic".
const TOPIC: &str = " - Topic";

pub struct Video<'a> {
    pub title: &'a str,
    pub channel: &'a str,
    pub seconds: f64,
    /// From a channel YouTube has checked, or one it made for an artist.
    pub official: bool,
}

/// They say nothing about which song it is.
const NOTES: [&str; 47] = [
    "official", "music", "musical", "video", "videos", "audio", "song", "songs", "lyric", "lyrics", "lyrical", "lirical", "visualizer",
    "visualiser", "clip", "mv", "hd", "hq", "uhd", "4k", "8k", "1080p", "720p", "60fps", "full", "with", "original", "movie", "film", "title",
    "track", "single", "latest", "new", "hit", "hits", "super", "superhit", "blockbuster", "ost", "soundtrack", "motion", "picture", "the",
    "album", "out", "now",
];

pub(crate) const LANGUAGES: [&str; 14] = [
    "telugu", "tamil", "hindi", "kannada", "malayalam", "bengali", "marathi", "punjabi", "english", "spanish", "korean", "japanese", "french",
    "german",
];

/// They say that it is another recording of the song, or something else about it.
const OTHERS: [&str; 73] = [
    "live", "concert", "unplugged", "acoustic", "cover", "covers", "karaoke", "instrumental", "remix", "mix", "dj", "mashup", "medley",
    "jukebox", "nonstop", "slowed", "reverb", "sped", "nightcore", "lofi", "8d", "boosted", "reaction", "reacts", "review", "status",
    "whatsapp", "ringtone", "shorts", "teaser", "trailer", "promo", "preview", "snippet", "glimpse", "speech", "event", "interview",
    "performance", "performs", "performed", "stage", "dance", "rehearsal", "making", "tutorial", "lesson", "piano", "guitar", "flute",
    "violin", "veena", "drum", "bgm", "tribute", "parody", "ai", "version", "edit", "extended", "demo", "reprise", "part", "pt", "vol", "male",
    "female", "duet", "sad", "loop", "hour", "hours", "bit",
];

/// A channel with one of these in its name sings the songs of others.
const OTHERS_CHANNELS: [&str; 4] = ["cover", "covers", "karaoke", "tribute"];

type Words = Vec<String>;

fn words(text: &str) -> Words {
    letters_only(text).split(' ').filter(|w| !w.is_empty()).map(str::to_string).collect()
}

fn is_note(word: &str) -> bool {
    NOTES.contains(&word) || LANGUAGES.contains(&word) || word.starts_with("remaster") || (word.len() == 4 && word.parse::<u16>().is_ok())
}

/// One letter more, less or other. Figures are no letters: "Part 1" is not "Part 2".
fn one_letter_apart(a: &str, b: &str) -> bool {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let (short, long) = if a.len() <= b.len() { (&a, &b) } else { (&b, &a) };
    if long.len() < 5 || long.len() - short.len() > 1 {
        return false;
    }
    let same = short.iter().zip(long.iter()).take_while(|(a, b)| a == b).count();
    let from = same + usize::from(short.len() == long.len());
    let figure = |all: &[char]| all.get(same).is_some_and(|c| c.is_numeric());
    from <= short.len() && short[from..] == long[same + 1..] && !figure(short) && !figure(long)
}

/// Whether two names are one: the same letters, or one letter apart in a word of five or more.
fn alike<T: AsRef<str>>(a: &[T], b: &[T]) -> bool {
    let all = |words: &[T]| words.iter().map(AsRef::as_ref).collect::<String>();
    if a.is_empty() || b.is_empty() {
        return false;
    }
    if all(a) == all(b) {
        return true;
    }
    let mut other = a.iter().zip(b).filter(|(a, b)| a.as_ref() != b.as_ref());
    a.len() == b.len() && other.next().is_some_and(|(a, b)| one_letter_apart(a.as_ref(), b.as_ref())) && other.next().is_none()
}

/// Whether the words are this name, with nothing but notes around it.
fn says(words: &[String], name: &[String]) -> bool {
    let before = words.iter().take_while(|w| is_note(w)).count();
    let after = words.iter().rev().take_while(|w| is_note(w)).count();
    (0..=before).any(|from| (words.len() - after..=words.len()).any(|to| from < to && alike(&words[from..to], name)))
}

/// The parts of a strict title. What stands after "feat." is one of its own.
fn parts(title: &str) -> Vec<&str> {
    let mut parts = vec![title];
    let marks: [&str; 19] =
        ["|", "｜", "(", ")", "[", "]", "{", "}", "–", "—", "•", "#", ": ", " -", "- ", " ll ", " feat. ", " ft. ", " featuring "];
    for mark in marks {
        parts = parts.into_iter().flat_map(|part| part.split(mark)).collect();
    }
    parts.retain(|part| part.chars().any(char::is_alphanumeric));
    parts
}

/// "Mira Vale - Topic", "MiraValeVEVO" and "Mira Vale Official" are Mira Vale.
fn is_channel_of(channel: &str, name: &str) -> bool {
    let bare = |text: &str| strict(text).chars().filter(|c| c.is_alphanumeric()).collect::<String>();
    let (channel, name) = (bare(channel.strip_suffix(TOPIC).unwrap_or(channel)), bare(name));
    let short = ["vevo", "official"].iter().find_map(|end| channel.strip_suffix(end)).unwrap_or(&channel);
    !name.is_empty() && (channel == name || short == name)
}

/// "Sung By: Mira Vale, Oro Lind, Music By: Ash" and "Singers - Mira Vale & Oro Lind" in what a label writes under its video.
static SUNG_BY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?im)(?:^|[|,.•]|\s{2})\W{0,4}(?:sung by|(?:playback )?singers?(?: names?| by)?|singer\(s\)|vocals?(?: by)?|vocalists?)\s*(?:[:\-–—]+|:-)\s*(.+)$")
        .expect("a fixed pattern")
});
/// The next of these, as "Music By:" or "Lyrics :", with what stands between it and the names before.
static NEXT_CREDIT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?:^|[,.;|•]|\s)\s*[^,.;|•:]{2,30}:").expect("a fixed pattern"));
const MOST_SINGERS: usize = 8;
const LONGEST_NAME: usize = 40;

/// The names in a credit, or none when it says something else.
fn credited(text: &str) -> Vec<String> {
    let text = text.split(['|', '•', '#', '\u{266a}']).next().unwrap_or_default();
    // "Mira Vale, Music By: Ash": what stands before the next credit, without its own words
    let text = NEXT_CREDIT.find(text).map_or(text, |next| &text[..next.start()]);
    let text = [" and ", " And ", " & "].iter().fold(text.to_string(), |text, word| text.replace(word, ", "));
    let names: Vec<String> = crate::scanner::artists::credit(text.trim().trim_end_matches(['.', ',', ';'])).each;
    let is_name = |name: &String| {
        name.chars().count() <= LONGEST_NAME && name.chars().any(char::is_alphabetic) && !name.contains("://") && !name.contains('@')
    };
    if names.len() <= MOST_SINGERS && names.iter().all(is_name) { names } else { Vec::new() }
}

/// Who sings a video: as YouTube itself has it, or as a label wrote under it. Empty where that is not known, and where it
/// says no more than the channel.
pub fn singers(channel: &str, known: &[String], about: &str) -> Vec<String> {
    // "Tide Music - Telugu" is Tide Music
    let label = channel.split(" - ").next().unwrap_or(channel);
    let own = |names: &[String]| names.iter().any(|name| is_channel_of(channel, name) || is_channel_of(label, name));
    if !known.is_empty() {
        return if known.len() == 1 && own(known) { Vec::new() } else { known.to_vec() };
    }
    if channel.ends_with(TOPIC) {
        return Vec::new();
    }
    let mut lines = SUNG_BY.captures_iter(about).map(|line| credited(&line[1])).filter(|names| !names.is_empty());
    let first = lines.next().unwrap_or_default();
    // several songs in one video
    if own(&first) || lines.any(|names| names != first) { Vec::new() } else { first }
}

/// Whether a song is only said to be by the channel it was found on.
pub fn by_channel(channel: &str, artist: &str) -> bool {
    is_channel_of(channel, artist) || artist == crate::scanner::artists::credit(channel).shown
}

/// What a line asks for.
struct Wanted {
    title: Words,
    albums: Vec<Words>,
    artists: Vec<Words>,
    names: Vec<String>,
    /// Words of its title that a recording of the song itself does not have.
    others: Words,
    /// The same with those of its album and its artists, which a video may have too.
    allowed: Words,
    live: bool,
    languages: Words,
    seconds: Option<f64>,
}

/// A title without a language, which says for whom the film was dubbed: "Paper Boats - Telugu".
fn without_language(title: &str) -> String {
    let foreign = |part: &str| words(part).iter().all(|w| LANGUAGES.contains(&w.as_str()));
    let of_name: Vec<&str> = parts(title).into_iter().filter(|part| !foreign(part)).collect();
    if of_name.len() == parts(title).len() || of_name.is_empty() { title.to_string() } else { of_name.join(" ") }
}

impl Wanted {
    fn of(line: &ImportSong) -> Self {
        let title = strict(&line.title);
        let album = line.album.as_deref();
        let (bare, _) = without_film(&title);
        let said = words(&bare);
        let around = words(&strict(&format!("{} {}", album.unwrap_or_default(), line.artist)));
        let among = |list: &[&str], words: &[String]| words.iter().filter(|w| list.contains(&w.as_str())).cloned().collect::<Words>();
        Self {
            title: words(&loose(&without_language(&bare))),
            albums: albums_of(&title, album).iter().map(|name| words(name)).collect(),
            artists: artist_keys(&line.artist).iter().map(|name| words(name)).collect(),
            names: artist_keys(&line.artist),
            others: among(&OTHERS, &said),
            allowed: among(&OTHERS, &[said.clone(), around.clone()].concat()),
            live: is_live(&bare, album),
            languages: among(&LANGUAGES, &[said, around].concat()),
            seconds: line.duration.filter(|s| *s > 0.0),
        }
    }

    fn is_artist(&self, name: &[String]) -> bool {
        self.artists.iter().any(|artist| says(name, artist))
    }

    /// Whether a part names the film or album, or somebody who sings here.
    fn speaks(&self, part: &str) -> (bool, bool) {
        let whole = words(part);
        let album = self.albums.iter().any(|album| says(&whole, album));
        let people = part.split([',', '&', '/']).flat_map(|some| some.split(" and "));
        (album, self.is_artist(&whole) || people.into_iter().any(|name| self.is_artist(&words(name))))
    }

    /// Where the title stands among the parts, as from and to. A bracket in it makes several parts of it.
    fn title_in(&self, parts: &[&str]) -> Vec<(usize, usize)> {
        let said: Vec<Words> = parts.iter().map(|part| words(part)).collect();
        let spans = (0..said.len()).flat_map(|from| (from + 1..=said.len().min(from + 3)).map(move |to| (from, to)));
        spans.filter(|(from, to)| says(&said[*from..*to].concat(), &self.title)).collect()
    }

    /// Another recording than the one that is asked for, by what it says of itself.
    fn is_another(&self, video: &Video) -> bool {
        let title = strict(video.title);
        let said = words(&title);
        let has = |word: &str| said.iter().any(|w| w == word);
        let foreign = LANGUAGES.iter().any(|l| has(l)) && !self.languages.is_empty() && !self.languages.iter().any(|l| has(l));
        foreign
            || said.iter().any(|w| OTHERS.contains(&w.as_str()) && !self.allowed.contains(w))
            || self.others.iter().any(|w| !has(w))
            || (self.live && !["live", "unplugged", "concert"].iter().any(|w| has(w)))
            || words(&strict(video.channel)).iter().any(|w| OTHERS_CHANNELS.contains(&w.as_str()) && !self.allowed.contains(w))
    }

    fn fits(&self, video: &Video) -> Option<Fit> {
        if self.title.is_empty() || self.is_another(video) {
            return None;
        }
        let (title, film) = without_film(&strict(video.title));
        let parts = parts(&title);
        let spoken: Vec<(bool, bool)> = parts.iter().map(|part| self.speaks(part)).collect();
        let film = film.is_some_and(|film| self.albums.iter().any(|album| alike(album, &words(&film))));
        let channel = self.names.iter().any(|name| is_channel_of(video.channel, name)) || self.is_artist(&words(&strict(video.channel)));
        let away = apart(self.seconds, Some(video.seconds));
        let mut best = None;
        for (from, to) in self.title_in(&parts) {
            let around = || spoken[..from].iter().chain(&spoken[to..]);
            let film = film || around().any(|(album, _)| *album);
            // "Oro Lind - Paper Boats" is hers, whoever has the channel
            let known = |at: usize| spoken[at].0 || spoken[at].1 || words(parts[at]).iter().all(|w| is_note(w));
            if !film && !around().any(|(_, artist)| *artist) && !(channel && (0..from).all(known)) {
                continue;
            }
            best = best.max(match away {
                Some(s) if s <= SAME_S => Some(Fit::Sure),
                Some(s) if s <= WITH_SCENE_S && film && video.official => Some(Fit::WithScene),
                // without a length to go by it has to come from a channel that is known to be the artist's or a label's
                None if video.official => Some(Fit::Sure),
                _ => None,
            });
        }
        best
    }

    /// The first of the best.
    fn best(&self, videos: &[Video], fits: impl Fn(&Video) -> Option<Fit>) -> Option<usize> {
        let key = |video: &Video, fit| {
            let foreign = self.languages.is_empty() && words(&strict(video.title)).iter().any(|w| LANGUAGES.contains(&w.as_str()));
            let tenths = apart(self.seconds, Some(video.seconds)).map_or(0, |s| (s * 10.0) as i64);
            (std::cmp::Reverse(fit), foreign, !video.official, tenths)
        };
        let fitting = videos.iter().enumerate().filter_map(|(at, video)| Some((key(video, fits(video)?), at)));
        fitting.min().map(|(_, at)| at)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Fit {
    WithScene,
    Sure,
}

/// The one of `videos`, found by a line's names, that surely is its song. `last`: nothing closer will be looked for, so
/// that a label's video with a scene around the song will do.
pub fn by_names(line: &ImportSong, videos: &[Video], last: bool) -> Option<usize> {
    let wanted = Wanted::of(line);
    wanted.best(videos, |video| wanted.fits(video).filter(|fit| last || *fit == Fit::Sure))
}

/// The one of `videos`, found by the code of a line's recording, that is its song. A search for a code nobody has may
/// find anything: the length has to fit, and the title or the channel speak for it.
pub fn by_code(line: &ImportSong, videos: &[Video]) -> Option<usize> {
    let wanted = Wanted::of(line);
    wanted.best(videos, |video| {
        let title = strict(video.title);
        let titled = !wanted.title_in(&parts(&without_film(&title).0)).is_empty();
        match apart(wanted.seconds, Some(video.seconds)) {
            Some(s) => (s <= SAME_S && (titled || video.official)).then_some(if titled { Fit::Sure } else { Fit::WithScene }),
            None => titled.then_some(Fit::Sure),
        }
    })
}

/// Words that only say what sort of video it is, whatever stands around them.
const OF_VIDEO: [&str; 26] = [
    "official", "music", "video", "videos", "audio", "song", "songs", "lyric", "lyrics", "lyrical", "lirical", "visualizer", "visualiser",
    "clip", "mv", "hd", "hq", "uhd", "4k", "8k", "1080p", "720p", "60fps", "full", "with", "upscaled",
];

fn is_of_video(word: &str) -> bool {
    OF_VIDEO.contains(&word) || word.starts_with("remaster")
}

/// Whether nothing but the video is spoken of.
fn is_all_video(text: &str) -> bool {
    let said = words(&strict(text));
    !said.is_empty() && said.iter().all(|w| is_note(w) || is_of_video(w)) && said.iter().any(|w| OF_VIDEO.contains(&w.as_str()))
}

/// `title` without the brackets that only speak of the video: "Paper Boats (Live) [Official Video]" is "Paper Boats (Live)".
/// "(Telugu)" and "(Remastered 2015)" say which recording it is, and stay.
fn without_video_brackets(title: &str) -> String {
    let mut out = String::with_capacity(title.len());
    let mut rest = title;
    while let Some(open) = rest.find(['(', '[']) {
        let end = if rest[open..].starts_with('(') { ')' } else { ']' };
        let Some(close) = rest[open..].find(end).map(|at| open + at) else { break };
        // the innermost: "(Live (Official Video))"
        let open = rest[..close].rfind(['(', '[']).unwrap_or(open);
        out.push_str(&rest[..if is_all_video(&rest[open + 1..close]) { open } else { close + 1 }]);
        rest = &rest[close + 1..];
    }
    out.push_str(rest);
    out.split_whitespace().collect::<Vec<_>>().join(" ").replace(" )", ")").replace(" ]", "]")
}

/// `text` without what its end says of the video, which has to be `least` words: one alone may be of the name.
fn without_video_end(text: &str, least: usize) -> &str {
    let text = text.trim();
    let of_end = |w: &&str| words(&strict(w)).iter().all(|w| is_of_video(w) || LANGUAGES.contains(&w.as_str()));
    let end: Vec<&str> = text.split(' ').rev().take_while(of_end).collect();
    let says = |names: &[&str]| end.iter().any(|w| names.contains(&strict(w).as_str()));
    let named = end.iter().filter(|w| w.chars().any(char::is_alphanumeric)).count();
    if named < least || !says(&["video", "videos", "audio", "lyric", "lyrics", "lyrical", "visualizer", "visualiser"]) {
        return text;
    }
    let bare = text[..text.len() - end.iter().map(|w| w.len()).sum::<usize>() - (end.len() - 1)].trim_end();
    if bare.is_empty() { text } else { bare }
}

/// How a song is called whose video has this title, and the film it is from where the title says so, as those of film
/// labels do: "Paper Boats Full Video Song | Harbor | Mira Vale, Oro Lind".
pub fn song_of(title: &str) -> (String, Option<String>) {
    let bare = without_video_brackets(title);
    let all: Vec<&str> = bare.split('|').map(str::trim).filter(|part| !part.is_empty()).collect();
    let parts: Vec<&str> = all.iter().copied().filter(|part| !is_all_video(part)).collect();
    let (true, [first, second, ..]) = (all.len() > 2, &parts[..]) else {
        return (without_video_end(&bare, 2).to_string(), None);
    };
    // "Full Video: Paper Boats Song"
    let begun = first.split_once(':').filter(|(said, name)| is_all_video(said) && !name.trim().is_empty());
    let first = begun.map_or(*first, |(_, name)| name.trim());
    // a language in brackets stands behind what is said of the video
    let (first, language) = match first.rsplit_once(" (") {
        Some((name, end)) if LANGUAGES.contains(&strict(end.trim_end_matches(')')).as_str()) => (name, format!(" ({end}")),
        _ => (first, String::new()),
    };
    let (mut name, mut other) = (without_video_end(first, 1), *second);
    let of_label = begun.is_some() || name != first || parts.len() < all.len() || first.ends_with(" Song");
    if !of_label {
        return (bare, None);
    }
    // the film may come first: "Harbor Video Songs | Paper Boats Full Video Song"
    let song = without_video_end(other, 2);
    if song != other {
        (name, other) = (song, name);
    }
    if begun.is_some() {
        name = name.strip_suffix(" Song").unwrap_or(name);
    }
    let name = name.trim_end_matches([' ', '-', '–', ':']);
    let (film, name) = match name.split_once(" - ") {
        Some((film, name)) => (film, name),
        None => (other, name),
    };
    let film = film.trim_matches(['#', '"', '“', '”', ' ']);
    let film = ["Movie", "Songs", "Film"].iter().find_map(|end| film.strip_suffix(end)?.strip_suffix(' ')).unwrap_or(film).trim();
    // several names are those who sing or play in it
    (format!("{}{language}", name.trim()), (!film.is_empty() && !film.contains([',', '&'])).then(|| film.to_string()))
}

/// What to search for by the film or album a line names; `None` where it names none.
pub fn film_words(line: &ImportSong) -> Option<String> {
    let title = strict(&line.title);
    let film = albums_of(&title, line.album.as_deref()).pop()?;
    Some(format!("{} {film}", loose(&without_language(&without_film(&title).0))))
}

/// A song in a collection of lyrics.
pub struct Sung<'a> {
    pub title: &'a str,
    pub artist: &'a str,
    pub album: &'a str,
    pub seconds: f64,
}

/// Seconds between a song and words that are to follow it.
pub const IN_TIME_S: f64 = 2.0;
/// A video has an opening or an end that the song has not: farther apart they are two versions.
pub const SAME_WORDS_S: f64 = 15.0;

/// What a song from YouTube is called without what is only said of the video: its title, and its film or whoever sings.
/// `line` has the names a playlist gave it, or the title of the video with its channel as the artist.
pub fn lyric_names(line: &ImportSong) -> Option<(String, String)> {
    const SAYS_VIDEO: [&str; 8] = ["video", "audio", "lyrical", "lyric", "lyrics", "official", "4k", "hd"];
    let title = strict(&line.title);
    let artist = artist_keys(&line.artist).into_iter().next();
    let is_video = title.contains('|') || title.contains(" ll ") || words(&title).iter().any(|w| SAYS_VIDEO.contains(&w.as_str()));
    if !is_video {
        let film = albums_of(&title, line.album.as_deref()).pop();
        return Some((loose(&without_language(&without_film(&title).0)), film.or(artist)?));
    }
    let (bare, film) = without_film(&title);
    let mut names = parts(&bare).into_iter().map(words).filter_map(|part| {
        let from = part.iter().position(|w| !is_note(w))?;
        let to = part.iter().rposition(|w| !is_note(w))?;
        Some(part[from..=to].join(" "))
    });
    Some((names.next()?, film.or_else(|| names.next()).or(artist)?))
}

/// The one of `found` that surely has the words of this song, its names as in [`lyric_names`] and its length no more
/// than `apart_s` from the song's.
pub fn by_words(line: &ImportSong, found: &[Sung], apart_s: f64) -> Option<usize> {
    let wanted = Wanted::of(line);
    let written: Vec<String> = found.iter().map(|s| format!("{} | {} | {}", s.title, s.album, s.artist)).collect();
    let videos: Vec<Video> = found
        .iter()
        .zip(&written)
        .map(|(s, title)| Video { title, channel: s.artist, seconds: s.seconds, official: true })
        .collect();
    let near = |video: &Video| apart(wanted.seconds, Some(video.seconds)).is_some_and(|s| s <= apart_s);
    let direct = wanted.best(&videos, |video| wanted.fits(video).filter(|_| near(video)));
    // the title of a video names the song somewhere in it
    direct.or_else(|| {
        let video = Video { title: &line.title, channel: &line.artist, seconds: wanted.seconds?, official: false };
        let is_named = |s: &Sung| {
            let song = ImportSong {
                title: s.title.into(),
                artist: s.artist.into(),
                album: Some(s.album.into()),
                duration: Some(s.seconds),
                ..ImportSong::default()
            };
            Wanted::of(&song).fits(&video).is_some()
        };
        wanted.best(&videos, |sung| {
            let at = videos.iter().position(|v| std::ptr::eq(v, sung))?;
            (near(sung) && is_named(&found[at])).then_some(Fit::Sure)
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(title: &str, artist: &str, album: &str, duration: Option<f64>) -> ImportSong {
        let album = Some(album.to_string()).filter(|a| !a.is_empty());
        ImportSong { title: title.into(), artist: artist.into(), album, duration, ..ImportSong::default() }
    }

    fn video<'a>(title: &'a str, channel: &'a str, seconds: f64, official: bool) -> Video<'a> {
        Video { title, channel, seconds, official }
    }

    /// Whether a line is found in a video of somebody's channel, three seconds longer.
    fn found(line: &ImportSong, title: &str, channel: &str) -> bool {
        by_names(line, &[video(title, channel, 203.0, false)], true).is_some()
    }

    #[test]
    fn title_and_artist_in_any_of_the_ways_they_are_written() {
        let boats = line("Paper Boats", "Mira Vale, Oro Lind", "", Some(200.0));
        for (title, channel, surely) in [
            ("Paper Boats", "Mira Vale - Topic", true),
            ("Paper Boats (Official Music Video) [4K]", "MiraValeVEVO", true),
            ("Mira Vale - Paper Boats (Lyrics)", "Some Fan", true),
            ("Paper Boats – Oro Lind", "Some Fan", true),
            ("Paper Boats feat. Oro Lind", "Some Fan", true),
            ("Paper Boats (Remastered 2011)", "Mira Vale", true),
            ("Fen Harker, Mira Vale - Paper Boats", "Some Fan", true),
            ("Paper Boats", "Some Fan", false),
            ("Fen Harker - Paper Boats", "Mira Vale", false),
            ("Paper Planes", "Mira Vale", false),
            ("More Paper Boats", "Mira Vale", false),
            ("Mira Vale", "Mira Vale", false),
        ] {
            assert_eq!(found(&boats, title, channel), surely, "{title} of {channel}");
        }
        assert!(!found(&line("Paper Boats", "", "", Some(200.0)), "Paper Boats", "Some Fan"));
        assert!(!found(&line("?!", "Mira Vale", "", Some(200.0)), "?!", "Mira Vale"));
    }

    #[test]
    fn a_song_of_a_film_is_known_by_the_film() {
        for (title, album) in [
            ("Paper Boats", "Glass Harbor (Original Motion Picture Soundtrack)"),
            (r#"Paper Boats (From "Glass Harbor")"#, "Hits of the Sea"),
            (r#"Paper Boats - From "Glass Harbor""#, ""),
            ("Paper Boats [TELUGU]", "Glass Harbor (Telugu)"),
            ("Paper Boats - Telugu", "Glass Harbor"),
        ] {
            let boats = line(title, "Somebody Wrong", album, Some(200.0));
            for (title, surely) in [
                ("Paper Boats Full Video Song | Glass Harbor | Fen Harker, Ines", true),
                ("Glass Harbor Movie Songs || Paper Boats Lyrical Video || Ines", true),
                ("Glass Harbor Telugu Movie - Paper Boats - Fen Harker", true),
                (r#"Paper Boats (From "Glass Harbor")"#, true),
                ("Paper Boats ll Glass Harbour ll Fen Harker", true),
                ("Paper Boats | Other Harbor | Fen Harker", false),
                ("Glass Harbor | Fen Harker", false),
                ("Paper Boats Audio Song", false),
            ] {
                assert_eq!(found(&boats, title, "Tide Music"), surely, "{} in {title}", boats.title);
            }
        }
        assert_eq!(film_words(&line(r#"Paper Boats (From "Glass Harbor")"#, "", "Hits", None)).as_deref(), Some("paper boats glass harbor"));
        assert_eq!(film_words(&line("Paper Boats", "Mira Vale", "", None)), None);
    }

    #[test]
    fn another_recording_is_taken_only_where_it_is_asked_for() {
        let boats = line("Paper Boats", "Mira Vale", "Harbor", Some(200.0));
        for other in ["Live at the Pier", "Piano Cover", "Karaoke", "Slowed + Reverb", "Reaction", "DJ Remix", "WhatsApp Status", "Part 2", "Female Version"] {
            assert!(!found(&boats, &format!("Mira Vale - Paper Boats ({other})"), "Mira Vale"), "{other}");
            let asked = line(&format!("Paper Boats ({other})"), "Mira Vale", "Harbor", Some(200.0));
            assert!(found(&asked, &format!("Mira Vale - Paper Boats ({other})"), "Mira Vale"), "{other}");
            assert!(!found(&asked, "Mira Vale - Paper Boats", "Mira Vale"), "{other}");
        }
        assert!(!found(&boats, "Paper Boats | Mira Vale", "Karaoke Harbor"));
        let concert = line("Paper Boats", "Mira Vale", "Live in Oslo", Some(200.0));
        assert!(!found(&concert, "Mira Vale - Paper Boats", "Mira Vale"));
        assert!(found(&concert, "Mira Vale - Paper Boats (Live)", "Mira Vale"));
        assert!(!found(&line("Paper Boats", "Mira Vale", "Harbor (Telugu)", Some(200.0)), "Paper Boats (Hindi) | Harbor", "Mira Vale"));
    }

    #[test]
    fn one_letter_is_forgiven_in_a_longer_word_and_nowhere_else() {
        for (a, b, one) in [
            ("vayyari", "vayari", true),
            ("harbor", "harbour", true),
            ("gajulu", "gagulu", true),
            ("harbor", "barber", false),
            ("vale", "vole", false),
            ("song1", "song2", false),
            ("harbor", "harbors2", false),
        ] {
            assert_eq!((one_letter_apart(a, b), one_letter_apart(b, a)), (one, one), "{a} {b}");
        }
        for (a, b, one) in [
            ("low tide", "lowtide", true),
            ("night harbor", "night harbour", true),
            ("night harbor", "nights harbour", false),
            ("theme harbor i", "theme harbor ii", false),
            ("harbor", "harbor nights", false),
        ] {
            assert_eq!(alike(&words(a), &words(b)), one, "{a} {b}");
        }
    }

    #[test]
    fn the_length_decides_and_a_scene_around_it_only_at_the_end() {
        let boats = line("Paper Boats", "Mira Vale", "Harbor", Some(200.0));
        let of_film = |seconds, official| video("Paper Boats | Harbor", "Tide Music", seconds, official);
        let by_her = |seconds| video("Mira Vale - Paper Boats", "Mira Vale", seconds, true);
        for (seconds, sure) in [(205.0, true), (195.0, true), (206.0, false)] {
            assert_eq!(by_names(&boats, &[by_her(seconds)], true).is_some(), sure, "{seconds}");
        }
        assert_eq!(by_names(&boats, &[of_film(214.0, true)], false), None, "a closer one may still come");
        assert_eq!(by_names(&boats, &[of_film(214.0, true)], true), Some(0));
        assert_eq!(by_names(&boats, &[of_film(214.0, false)], true), None);
        assert_eq!(by_names(&boats, &[of_film(216.0, true)], true), None);
        assert_eq!(by_names(&boats, &[of_film(210.0, true), of_film(204.0, false)], true), Some(1));
        assert_eq!(by_names(&boats, &[of_film(200.0, false), of_film(203.0, true), of_film(201.0, true)], true), Some(2));
        for unknown in [None, Some(0.0)] {
            let boats = line("Paper Boats", "Mira Vale", "Harbor", unknown);
            assert_eq!(by_names(&boats, &[of_film(200.0, false), of_film(300.0, true)], true), Some(1));
        }
    }

    #[test]
    fn a_song_has_the_name_of_the_song_and_not_of_its_video() {
        for (video, song, film) in [
            ("Paper Boats", "Paper Boats", None),
            ("Paper Boats (Official Video)", "Paper Boats", None),
            ("Paper Boats (Live 1977) (Official Music Video) [HD]", "Paper Boats (Live 1977)", None),
            ("Paper Boats [Official Video] (4K Remaster)", "Paper Boats", None),
            ("Paper Boats (Remastered 2015)", "Paper Boats (Remastered 2015)", None),
            ("Paper Boats (Telugu)", "Paper Boats (Telugu)", None),
            ("Paper Boats (feat. Ines) Official Video", "Paper Boats (feat. Ines)", None),
            ("Paper Boats (half a bracket", "Paper Boats (half a bracket", None),
            ("Love Song", "Love Song", None),
            ("Music Video", "Music Video", None),
            ("Mira Vale | Paper Boats | Harbor Records", "Mira Vale | Paper Boats | Harbor Records", None),
            ("Paper Boats Video Song (4K) (Telugu) | #GlassHarbor | Ines | Fen", "Paper Boats (Telugu)", Some("GlassHarbor")),
            ("Paper Boats Full Video Song || Glass Harbor || Ines, Fen", "Paper Boats", Some("Glass Harbor")),
            ("Paper Boats - 8K Video Song | Glass Harbor | Ines", "Paper Boats", Some("Glass Harbor")),
            ("Glass Harbor - Paper Boats Lyric Video | Ines | Fen", "Paper Boats", Some("Glass Harbor")),
            ("Glass Harbor - Paper Boats Video Telugu | Ines | Fen", "Paper Boats", Some("Glass Harbor")),
            ("Paper Boats Lyrical Video Song | Ines, Fen | Glass Harbor", "Paper Boats", None),
            ("Full Video: Paper Boats Song (Telugu) | Glass Harbor Songs | Ines,Fen | Oro", "Paper Boats (Telugu)", Some("Glass Harbor")),
            ("Full Video: Paper Boats (Telugu) | Glass Harbor | Ines", "Paper Boats (Telugu)", Some("Glass Harbor")),
            ("Paper Boats | Full Song | Glass Harbor | Ines, Fen", "Paper Boats", Some("Glass Harbor")),
            ("Paper Boats - Lyrical | Glass Harbor Movie | Ines", "Paper Boats", Some("Glass Harbor")),
            ("Glass Harbor - Paper Boats Video | Ines | Fen", "Paper Boats", Some("Glass Harbor")),
            ("Paper Boats Song (Telugu) | Glass Harbor | Ines", "Paper Boats Song (Telugu)", Some("Glass Harbor")),
            ("Glass Harbor Video Songs | Paper Boats Full Video Song | Ines", "Paper Boats", Some("Glass Harbor")),
            ("Paper Boats (Remix (Official Video))", "Paper Boats (Remix)", None),
            ("紙の舟 Official Video", "紙の舟", None),
        ] {
            let (name, of) = song_of(video);
            assert_eq!((name.as_str(), of.as_deref()), (song, film), "{video}");
        }
    }

    #[test]
    fn a_labels_video_is_by_those_who_sing_it() {
        let sung = |about: &str| singers("Tide Music - Telugu", &[], about).join("; ");
        for (about, names) in [
            (r#"Tide Presents "Paper Boats" From "Harbor". Starring By: Ash,Moss, Sung By: Mira Vale, Music By: Oro Lind, Lyrics By: Fen."#, "Mira Vale"),
            ("Song: Paper Boats\nSingers: Mira Vale, Ines & Oro Lind\nMusic: Fen Harker", "Mira Vale; Ines; Oro Lind"),
            ("♪ Singer - Mira Vale\n♪ Music - Fen", "Mira Vale"),
            ("Singer(s): Mira Vale and Ines | Music: Fen", "Mira Vale; Ines"),
            ("Vocals by: Mira Vale.", "Mira Vale"),
            ("Singer: Mira Vale\n...\nSinger : Mira Vale", "Mira Vale"),
            ("1. Paper Boats\nSinger: Mira Vale\n2. Low Tide\nSinger: Ines", ""),
            ("Singers: Tide Music", ""),
            ("Artist Name: Ash, Moss\nMusic: Fen", ""),
            ("Singers: https://shelf.example/all", ""),
            ("The singers of this film are well known - to everybody who has ever been near a harbor in the evening", ""),
            ("", ""),
        ] {
            assert_eq!(sung(about), names, "{about}");
        }
        let names = |all: &[&str]| all.iter().map(|name| name.to_string()).collect::<Vec<_>>();
        let about = "Singer: Somebody Else";
        assert_eq!(singers("Tide Music", &names(&["Mira Vale", "Ines"]), about), names(&["Mira Vale", "Ines"]));
        assert_eq!(singers("Mira Vale - Topic", &names(&["Mira Vale", "Ines"]), about), names(&["Mira Vale", "Ines"]));
        assert!(singers("MiraValeVEVO", &names(&["Mira Vale"]), about).is_empty());
        assert!(singers("Mira Vale - Topic", &[], about).is_empty());
        assert!(by_channel("Tide Music - Telugu", "Tide Music - Telugu") && by_channel("Mira Vale Official", "Mira Vale"));
        assert!(!by_channel("Tide Music", "Mira Vale"));
    }

    #[test]
    fn lyrics_are_asked_for_with_the_names_of_the_song_and_not_of_the_video() {
        for (title, artist, album, names) in [
            (r#"Paper Boats (From "Glass Harbor")"#, "Mira Vale", "Hits", ("paper boats", "glass harbor")),
            ("Paper Boats - Telugu", "Mira Vale", "Glass Harbor (Telugu)", ("paper boats", "glass harbor")),
            ("Low - High Song", "Mira Vale, Ines", "", ("low high song", "mira vale")),
            ("Paper Boats Full Video Song | Glass Harbor | Ines", "Tide Music", "", ("paper boats", "glass harbor")),
            ("Paper Boats (Official Video)", "Mira Vale", "", ("paper boats", "mira vale")),
            (r#"Paper Boats - Lyrical (From "Glass Harbor")"#, "Tide Music", "", ("paper boats", "glass harbor")),
        ] {
            let (title, other) = lyric_names(&line(title, artist, album, None)).unwrap();
            assert_eq!((title.as_str(), other.as_str()), names);
        }
        assert_eq!(lyric_names(&line("Paper Boats", "", "", None)), None);
        assert_eq!(lyric_names(&line("Official Video", "Mira Vale", "", None)), None);
    }

    #[test]
    fn words_are_taken_only_from_the_song_itself() {
        let sung = |title, artist, album, seconds| Sung { title, artist, album, seconds };
        let row = line(r#"Paper Boats (From "Glass Harbor")"#, "Ines", "Hits", Some(200.0));
        let video = line("Glass Harbor Songs | Paper Boats Full Video Song | Ines, Fen Harker", "Tide Music", "", Some(200.0));
        for asked in [&row, &video] {
            let fits = |s| by_words(asked, &[s], IN_TIME_S).is_some();
            assert!(fits(sung("Paper Boats", "Somebody Else", "Glass Harbor", 201.0)), "{}", asked.title);
            assert!(fits(sung("Paper Boats", "Mira Vale & Ines", "Best", 198.0)), "{}", asked.title);
            assert!(!fits(sung("Paper Boats", "Somebody Else", "Other Harbor", 200.0)), "{}", asked.title);
            assert!(!fits(sung("Paper Planes", "Ines", "Glass Harbor", 200.0)), "{}", asked.title);
            assert!(!fits(sung("Paper Boats", "Ines", "Glass Harbor", 203.0)), "{}", asked.title);
            assert!(!fits(sung("Paper Boats (Live)", "Ines", "Glass Harbor", 200.0)), "{}", asked.title);
        }
        let dubbed = line("Paper Boats [TELUGU]", "Ines", "Glass Harbor", Some(200.0));
        let hits = [sung("Paper Boats [Hindi]", "Ines", "Glass Harbor", 200.0), sung("Paper Boats", "Ines", "Glass Harbor", 201.0)];
        assert_eq!(by_words(&dubbed, &hits, IN_TIME_S), Some(1));
        assert_eq!(by_words(&line("Paper Boats", "Ines", "", Some(200.0)), &hits, IN_TIME_S), Some(1), "one without a language first");
        assert_eq!(by_words(&line("Paper Boats", "Ines", "Glass Harbor", None), &hits, IN_TIME_S), None);
    }

    #[test]
    fn a_code_alone_is_not_enough() {
        let boats = line("Paper Boats", "Mira Vale", "Harbor", Some(200.0));
        assert_eq!(by_code(&boats, &[video("Paper Boats", "Release - Topic", 204.0, true)]), Some(0));
        assert_eq!(by_code(&boats, &[video("紙の舟", "Tide Music", 200.0, true), video("Paper Boats", "Some Fan", 203.0, false)]), Some(1));
        assert_eq!(by_code(&boats, &[video("紙の舟", "Tide Music", 200.0, true)]), Some(0));
        assert_eq!(by_code(&boats, &[video("Paper Boats", "Tide Music", 206.0, true)]), None);
        assert_eq!(by_code(&boats, &[video("Low Tide", "Some Fan", 200.0, false)]), None);
        let boats = line("Paper Boats", "Mira Vale", "Harbor", None);
        assert_eq!(by_code(&boats, &[video("Low Tide", "Tide Music", 200.0, true), video("Paper Boats", "Some Fan", 90.0, false)]), Some(1));
    }
}
