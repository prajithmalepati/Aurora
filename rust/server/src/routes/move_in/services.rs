//! Public playlists of music services, read from what each shows to anybody: no account and no key.

use aurora_core::csv_list::{self, Entry};
use axum::http::StatusCode;
use serde_json::Value;
use url::Url;

use super::{Cut, Found, Refusal, word};

/// YouTube's page of a hundred songs is a little over 2 MB, Deezer's thousand as much.
const MOST_BYTES: u64 = 12 * 1024 * 1024;
const MOST_SONGS: usize = 10_000;
/// Spotify and YouTube put no more on their pages.
const PAGE: usize = 100;
const DEEZER_STEP: usize = 1000;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Service {
    Spotify,
    Deezer,
    Apple,
    YouTube,
}

impl Service {
    pub(super) fn name(self) -> &'static str {
        match self {
            Service::Spotify => "Spotify",
            Service::Deezer => "Deezer",
            Service::Apple => "Apple Music",
            Service::YouTube => "YouTube",
        }
    }

    /// The only address that is asked for its lists.
    pub(super) fn address(self) -> &'static str {
        match self {
            Service::Spotify => "https://open.spotify.com",
            Service::Deezer => "https://api.deezer.com",
            Service::Apple => "https://music.apple.com",
            Service::YouTube => "https://www.youtube.com",
        }
    }

    fn private(self) -> Refusal {
        let name = self.name();
        Refusal(StatusCode::NOT_FOUND, format!("{name} shows no playlist at this link. If it is private, make it public there first."))
    }

    fn changed(self) -> Refusal {
        let name = self.name();
        Refusal(
            StatusCode::BAD_GATEWAY,
            format!("The list could not be read: {name} seems to have changed its page. You can bring in the playlist as a file instead."),
        )
    }
}

#[derive(Debug, PartialEq)]
pub(super) struct Link {
    pub(super) service: Service,
    /// Where the list is under the service's address.
    path: String,
}

fn is_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 100 && id.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) && id != ".."
}

impl Link {
    /// The playlist a link means. Only its id is taken over; the address asked is always one of Aurora's own.
    pub(super) fn read(text: &str) -> Result<Self, Refusal> {
        let no = |why: &str| Refusal(StatusCode::BAD_REQUEST, why.to_string());
        let unknown = || no("This is not a link to a playlist on Spotify, Deezer, Apple Music or YouTube.");
        let text = text.trim();
        if let Some(id) = text.strip_prefix("spotify:playlist:").filter(|id| is_id(id)) {
            return Ok(Link { service: Service::Spotify, path: format!("/embed/playlist/{id}") });
        }
        let whole = if text.contains("://") { text.to_string() } else { format!("https://{text}") };
        let url = Url::parse(&whole).map_err(|_| unknown())?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err(unknown());
        }
        let parts: Vec<&str> = url.path().split('/').filter(|p| !p.is_empty()).collect();
        let after = |key: &str| parts.iter().position(|p| *p == key).map(|at| &parts[at + 1..]).unwrap_or_default();
        let (service, path) = match url.host_str().unwrap_or_default() {
            "open.spotify.com" => {
                let id = after("playlist").first().filter(|id| is_id(id)).ok_or_else(unknown)?;
                (Service::Spotify, format!("/embed/playlist/{id}"))
            }
            "www.deezer.com" | "deezer.com" => {
                let id = after("playlist").first().filter(|id| id.bytes().all(|b| b.is_ascii_digit())).ok_or_else(unknown)?;
                (Service::Deezer, format!("/playlist/{id}"))
            }
            "music.apple.com" => {
                if parts.first() == Some(&"library") {
                    return Err(no("This link opens only in your own library. In Apple Music, share the playlist and copy that link."));
                }
                let id = after("playlist").last().filter(|id| id.starts_with("pl.") && is_id(id)).ok_or_else(unknown)?;
                let country = parts[0];
                let country = if country.len() == 2 && country.bytes().all(|b| b.is_ascii_lowercase()) { country } else { "us" };
                (Service::Apple, format!("/{country}/playlist/{id}"))
            }
            "music.youtube.com" | "www.youtube.com" | "m.youtube.com" | "youtube.com" | "youtu.be" => {
                let id = url.query_pairs().find(|(key, _)| key == "list").map(|(_, id)| id.into_owned());
                let id = id.filter(|id| is_id(id)).ok_or_else(unknown)?;
                // liked songs, "watch later" and mixes made for one person; those of YouTube Music's editors are for all
                let mix = id.starts_with("RD") && !id.starts_with("RDCLAK5uy_");
                if mix || matches!(&id[..], "LM" | "LL" | "WL") {
                    return Err(no("Only you can see this list. On YouTube, put its songs into a playlist that is public or unlisted."));
                }
                (Service::YouTube, format!("/playlist?list={id}"))
            }
            "spotify.link" | "link.deezer.com" | "deezer.page.link" => {
                return Err(no("This is a short link. Open it in your browser and copy the address from there."));
            }
            _ => return Err(unknown()),
        };
        Ok(Link { service, path })
    }
}

/// One GET, with the answer's text.
async fn ask(client: &reqwest::Client, service: Service, url: &str) -> Result<String, Refusal> {
    let name = service.name();
    let refused = || Refusal(StatusCode::BAD_GATEWAY, format!("{name} does not show this list to Aurora. You can bring in the playlist as a file instead."));
    let answer = client.get(url).send().await.map_err(|e| {
        // to a page for signing in or agreeing to something
        if e.is_redirect() {
            return refused();
        }
        Refusal(StatusCode::BAD_GATEWAY, format!("{name} could not be reached. Are you online?"))
    })?;
    match answer.status().as_u16() {
        200..=299 => {}
        404 | 410 => return Err(service.private()),
        429 | 500..=599 => return Err(busy(service)),
        _ => return Err(refused()),
    }
    let body = crate::routes::addons::read_body_capped(answer, MOST_BYTES).await.map_err(|_| service.changed())?;
    Ok(String::from_utf8_lossy(&body).into_owned())
}

fn busy(service: Service) -> Refusal {
    Refusal(StatusCode::BAD_GATEWAY, format!("{} is busy. Try again in a few minutes.", service.name()))
}

/// The list behind the link. `base` is the service's address, except in tests.
pub(super) async fn fetch(client: &reqwest::Client, base: &str, link: &Link) -> Result<Found, Refusal> {
    let service = link.service;
    let url = format!("{base}{}", link.path);
    let page = ask(client, service, &url).await?;
    let mut found = match service {
        Service::Spotify => spotify(&page)?,
        Service::Apple => apple(&page)?,
        Service::YouTube => youtube(&page)?,
        Service::Deezer => deezer(client, &url, &page).await?,
    };
    found.songs.retain(|s| !s.title.is_empty());
    Ok(found)
}

/// The JSON a page carries between `before` and `</script>`.
fn carried(page: &str, before: &str) -> Option<Value> {
    let from = &page[page.find(before)? + before.len()..];
    let json = from[..from.find("</script>")?].trim_end().trim_end_matches(';');
    serde_json::from_str(json).ok()
}

fn list<'a>(at: &'a Value, pointer: &str) -> Option<&'a Vec<Value>> {
    at.pointer(pointer).and_then(Value::as_array)
}

fn ms(value: &Value) -> Option<f64> {
    value.as_f64().filter(|ms| *ms > 0.0).map(|ms| ms / 1000.0)
}

fn spotify(page: &str) -> Result<Found, Refusal> {
    let changed = || Service::Spotify.changed();
    let at = &page[page.find("id=\"__NEXT_DATA__\"").ok_or_else(changed)?..];
    let data = carried(at, ">").ok_or_else(changed)?;
    let props = data.pointer("/props/pageProps").ok_or_else(changed)?;
    if props["status"].as_u64() == Some(404) {
        return Err(Service::Spotify.private());
    }
    let list_of = props.pointer("/state/data/entity").ok_or_else(changed)?;
    let rows = list(list_of, "/trackList").ok_or_else(changed)?;
    let songs = rows
        .iter()
        .filter(|row| row["entityType"].as_str().is_none_or(|kind| kind == "track"))
        .map(|row| Entry {
            title: word(&row["title"]),
            // "A,\u{a0}B"
            artist: word(&row["subtitle"]),
            duration: ms(&row["duration"]),
            ..Default::default()
        })
        .collect();
    // the page does not say how long the whole list is
    let cut = (rows.len() >= PAGE).then_some(Cut { first: rows.len(), of: None });
    named(Service::Spotify, word(&list_of["name"]), songs, rows.len(), cut)
}

fn apple(page: &str) -> Result<Found, Refusal> {
    let changed = || Service::Apple.changed();
    let at = &page[page.find("id=\"serialized-server-data\"").ok_or_else(changed)?..];
    let data = carried(at, ">").ok_or_else(changed)?;
    let sections = list(&data, "/data/0/data/sections").ok_or_else(changed)?;
    let of_kind = |kind: &'static str| {
        sections.iter().filter(move |s| s["itemKind"] == kind).filter_map(|s| s["items"].as_array()).flatten()
    };
    let head = of_kind("containerDetailHeaderLockup").next().ok_or_else(changed)?;
    let songs: Vec<Entry> = of_kind("trackLockup")
        .map(|row| Entry {
            title: word(&row["title"]),
            artist: word(&row["artistName"]),
            album: Some(word(&row["tertiaryLinks"][0]["title"])).filter(|a| !a.is_empty()),
            duration: ms(&row["duration"]),
            ..Default::default()
        })
        .collect();
    let (rows, all) = (songs.len(), head["trackCount"].as_u64().unwrap_or(0) as usize);
    let cut = (rows < all).then_some(Cut { first: rows, of: Some(all) });
    named(Service::Apple, word(&head["title"]), songs, rows, cut)
}

fn youtube(page: &str) -> Result<Found, Refusal> {
    let changed = || Service::YouTube.changed();
    let data = carried(page, "var ytInitialData = ").ok_or_else(changed)?;
    let Some(contents) = data.get("contents") else {
        let gone = list(&data, "/alerts").is_some_and(|alerts| !alerts.is_empty());
        return Err(if gone { Service::YouTube.private() } else { changed() });
    };
    let rows = list(
        contents,
        "/twoColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/itemSectionRenderer/contents",
    )
    .ok_or_else(changed)?;
    let videos: Vec<&Value> = rows.iter().filter_map(|row| row.get("lockupViewModel")).collect();
    let songs = videos.iter().filter_map(|video| {
        let words = &video["metadata"]["lockupMetadataViewModel"];
        let channel = word(&words["metadata"]["contentMetadataViewModel"]["metadataRows"][0]["metadataParts"][0]["text"]["content"]);
        let shown = badge(&video["contentImage"]).and_then(csv_list::length);
        // "[Private video]" and "[Deleted video]", in whatever language
        let title = word(&words["title"]["content"]);
        if shown.is_none() && title.starts_with('[') && title.ends_with(']') {
            return None;
        }
        let (artist, title) = of_video(&channel, &title);
        Some(Entry { title, artist, duration: shown, ..Default::default() })
    });
    let songs = songs.collect();
    let cut = (videos.len() >= PAGE && videos.len() < rows.len()).then_some(Cut { first: videos.len(), of: None });
    named(Service::YouTube, word(&data["metadata"]["playlistMetadataRenderer"]["title"]), songs, videos.len(), cut)
}

/// The length on a video's picture.
fn badge(at: &Value) -> Option<&str> {
    match at {
        Value::Object(fields) => match fields.get("thumbnailBadgeViewModel") {
            Some(badge) => badge["text"].as_str().filter(|t| t.contains(':')),
            None => fields.values().find_map(badge),
        },
        Value::Array(items) => items.iter().find_map(badge),
        _ => None,
    }
}

/// A title without "(Official Video)" and the like; "(Live)" stays.
fn without_notes(title: &str) -> String {
    const NOTES: [&str; 10] =
        ["official", "oficial", "video", "vídeo", "audio", "lyric", "lyrics", "visualizer", "visualiser", "videoclip"];
    let mut kept = String::new();
    let mut rest = title;
    while let Some(open) = rest.find(['(', '[']) {
        let Some(length) = rest[open..].find([')', ']']) else { break };
        let end = open + length + 1;
        let note = rest[open..end].to_lowercase();
        if note.split(|c: char| !c.is_alphanumeric()).any(|w| NOTES.contains(&w)) {
            kept.push_str(rest[..open].trim_end());
        } else {
            kept.push_str(&rest[..end]);
        }
        rest = &rest[end..];
    }
    kept + rest
}

/// Artist and title of a video: "Mira Vale - Low Tide (Official Video)" of the channel "Mira Vale" is "Low Tide".
fn of_video(channel: &str, title: &str) -> (String, String) {
    let artist = channel.strip_suffix(" - Topic").or_else(|| channel.strip_suffix("VEVO")).unwrap_or(channel).trim();
    let bare = without_notes(title);
    let bare = Some(bare.trim()).filter(|t| !t.is_empty()).unwrap_or(title);
    let ours = artist.to_lowercase();
    let is_artist = |side: &str| !ours.is_empty() && side.trim().to_lowercase().starts_with(&ours);
    let title = match bare.split_once(" - ") {
        Some((before, after)) if is_artist(before) => after,
        Some((before, after)) if is_artist(after) => before,
        _ => bare,
    };
    (artist.to_string(), title.trim().to_string())
}

async fn deezer(client: &reqwest::Client, url: &str, answer: &str) -> Result<Found, Refusal> {
    let changed = || Service::Deezer.changed();
    let head = deezer_answer(answer)?;
    let name = word(&head["title"]);
    let all = head["nb_tracks"].as_u64().ok_or_else(changed)? as usize;
    let mut songs = Vec::new();
    // songs may have gone since they were counted: an empty part is the end too
    for index in (0..all.min(MOST_SONGS)).step_by(DEEZER_STEP) {
        let part = ask(client, Service::Deezer, &format!("{url}/tracks?index={index}&limit={DEEZER_STEP}")).await?;
        let part = deezer_answer(&part)?;
        let rows = part["data"].as_array().ok_or_else(changed)?;
        if rows.is_empty() {
            break;
        }
        songs.extend(rows.iter().map(|row| Entry {
            title: word(&row["title"]),
            artist: word(&row["artist"]["name"]),
            album: Some(word(&row["album"]["title"])).filter(|a| !a.is_empty()),
            duration: row["duration"].as_f64().filter(|s| *s > 0.0),
            isrc: row["isrc"].as_str().and_then(aurora_core::recording::isrc),
            ..Default::default()
        }));
    }
    let rows = songs.len();
    let cut = (all > MOST_SONGS).then_some(Cut { first: rows, of: Some(all) });
    named(Service::Deezer, name, songs, rows, cut)
}

/// Deezer says with 200 what went wrong.
fn deezer_answer(text: &str) -> Result<Value, Refusal> {
    let answer: Value = serde_json::from_str(text).map_err(|_| Service::Deezer.changed())?;
    match answer.get("error") {
        None => Ok(answer),
        // too many requests, or its own trouble
        Some(error) if matches!(error["code"].as_u64(), Some(4 | 700)) => Err(busy(Service::Deezer)),
        Some(_) => Err(Service::Deezer.private()),
    }
}

/// Rows without a single title are not an empty list but a page that has changed.
fn named(service: Service, name: String, songs: Vec<Entry>, rows: usize, cut: Option<Cut>) -> Result<Found, Refusal> {
    if rows > 0 && songs.iter().all(|s| s.title.is_empty()) {
        return Err(service.changed());
    }
    let name = if name.is_empty() { format!("From {}", service.name()) } else { name };
    Ok(Found { name, songs, cut })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn song(title: &str, artist: &str, album: Option<&str>, duration: Option<f64>) -> Entry {
        Entry { title: title.into(), artist: artist.into(), album: album.map(Into::into), duration, ..Default::default() }
    }

    fn link(text: &str) -> Link {
        Link::read(text).unwrap_or_else(|e| panic!("{text}: {}", e.1))
    }

    /// What Aurora makes of one answer, whatever is asked.
    async fn answered(text: &str, status: u16, body: &str) -> Result<Found, Refusal> {
        let server = MockServer::start().await;
        Mock::given(method("GET")).respond_with(ResponseTemplate::new(status).set_body_string(body)).mount(&server).await;
        fetch(&aurora_core::proxy::direct().build().unwrap(), &server.uri(), &link(text)).await
    }

    const SPOTIFY: &str = "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc";
    const APPLE: &str = "https://music.apple.com/us/playlist/harbor/pl.u-abc123";
    const YOUTUBE: &str = "https://music.youtube.com/playlist?list=PLabc_-1&si=x";
    const DEEZER: &str = "https://www.deezer.com/fr/playlist/908622995";

    #[test]
    fn links_of_every_sort() {
        for (text, service, path) in [
            (SPOTIFY, Service::Spotify, "/embed/playlist/37i9dQZF1DXcBWIGoYBM5M"),
            (" open.spotify.com/intl-de/playlist/abc ", Service::Spotify, "/embed/playlist/abc"),
            ("https://open.spotify.com/user/x/playlist/abc", Service::Spotify, "/embed/playlist/abc"),
            ("spotify:playlist:abc", Service::Spotify, "/embed/playlist/abc"),
            (DEEZER, Service::Deezer, "/playlist/908622995"),
            (APPLE, Service::Apple, "/us/playlist/pl.u-abc123"),
            ("https://music.apple.com/playlist/pl.abc", Service::Apple, "/us/playlist/pl.abc"),
            (YOUTUBE, Service::YouTube, "/playlist?list=PLabc_-1"),
            ("https://www.youtube.com/watch?v=x&list=PLabc", Service::YouTube, "/playlist?list=PLabc"),
            ("https://music.youtube.com/playlist?list=RDCLAK5uy_x", Service::YouTube, "/playlist?list=RDCLAK5uy_x"),
        ] {
            assert_eq!(link(text), Link { service, path: path.into() }, "{text}");
        }
    }

    #[test]
    fn other_addresses_are_never_asked() {
        for text in [
            "",
            "hello",
            "file:///etc/passwd",
            "http://127.0.0.1/playlist/1",
            "https://open.spotify.com.example/playlist/abc",
            "https://open.spotify.com@example.com/playlist/abc",
            "https://example.com/?u=open.spotify.com/playlist/abc",
            "https://open.spotify.com/album/abc",
            "https://open.spotify.com/playlist/",
            "https://open.spotify.com/playlist/a%2Fb",
            "https://www.deezer.com/playlist/1x",
            "https://music.apple.com/us/album/x/123",
            "https://www.youtube.com/watch?v=x",
            "https://www.youtube.com/playlist?list=a%26b%3Dc",
        ] {
            let refusal = Link::read(text).unwrap_err();
            assert_eq!((refusal.0, refusal.1.starts_with("This is not a link to a playlist")), (StatusCode::BAD_REQUEST, true), "{text}");
        }
        for (text, why) in [
            ("https://spotify.link/abc", "short link"),
            ("https://link.deezer.com/s/abc", "short link"),
            ("https://music.apple.com/library/playlist/p.abc", "your own library"),
            ("https://music.youtube.com/playlist?list=LM", "Only you can see"),
            ("https://www.youtube.com/watch?v=x&list=RDx", "Only you can see"),
        ] {
            assert!(Link::read(text).unwrap_err().1.contains(why), "{text}");
        }
    }

    fn spotify_page(rows: Value) -> String {
        let data = json!({"props": {"pageProps": {"state": {"data": {"entity": {"type": "playlist", "name": "Night <b>drive</b>", "trackList": rows}}}}}});
        format!("<!DOCTYPE html><title>x</title><script id=\"__NEXT_DATA__\" type=\"application/json\">{data}</script></body></html>")
    }

    #[tokio::test]
    async fn spotify_shows_its_first_hundred() {
        let page = spotify_page(json!([
            {"uri": "spotify:track:1", "title": "Low Tide", "subtitle": "Mira Vale,\u{a0}The Lanterns", "duration": 225834, "entityType": "track"},
            {"uri": "spotify:episode:1", "title": "A talk", "subtitle": "Somebody", "duration": 1, "entityType": "episode"},
        ]));
        let found = answered(SPOTIFY, 200, &page).await.unwrap();
        assert_eq!(found.name, "Night <b>drive</b>");
        assert_eq!(found.songs, [song("Low Tide", "Mira Vale, The Lanterns", None, Some(225.834))]);
        assert_eq!(found.cut, None);

        let rows: Vec<Value> = (0..100).map(|n| json!({"title": format!("Song {n}"), "subtitle": "A", "duration": 1000})).collect();
        let found = answered(SPOTIFY, 200, &spotify_page(json!(rows))).await.unwrap();
        assert_eq!((found.songs.len(), found.cut), (100, Some(Cut { first: 100, of: None })));
    }

    #[tokio::test]
    async fn apple_music_says_how_long_the_list_is() {
        let data = json!({"data": [{"data": {"sections": [
            {"itemKind": "containerDetailHeaderLockup", "items": [{"title": "Harbor", "trackCount": 3}]},
            {"itemKind": "trackLockup", "items": [
                {"title": "Low Tide", "artistName": "Mira Vale & The Lanterns", "duration": 241562, "tertiaryLinks": [{"title": "Harbor, Night"}]},
                {"title": "Paper Boats", "artistName": "Mira Vale", "duration": 1000, "tertiaryLinks": null},
            ]},
            {"itemKind": "bubbleLockup", "items": [{"title": "Mira Vale"}]},
        ]}}]});
        let page = format!("<script type=\"application/json\" id=\"serialized-server-data\">{data}</script>");
        let found = answered(APPLE, 200, &page).await.unwrap();
        assert_eq!(found.name, "Harbor");
        assert_eq!(
            found.songs,
            [
                song("Low Tide", "Mira Vale & The Lanterns", Some("Harbor, Night"), Some(241.562)),
                song("Paper Boats", "Mira Vale", None, Some(1.0)),
            ]
        );
        assert_eq!(found.cut, Some(Cut { first: 2, of: Some(3) }));
    }

    fn video(title: &str, channel: &str, length: Option<&str>) -> Value {
        json!({"lockupViewModel": {
            "contentImage": {"thumbnailViewModel": {"image": {}, "overlays": [
                {"thumbnailBottomOverlayViewModel": {"badges": [{"thumbnailBadgeViewModel": {"text": length}}]}}
            ]}},
            "metadata": {"lockupMetadataViewModel": {"title": {"content": title}, "metadata": {"contentMetadataViewModel": {
                "metadataRows": [{"metadataParts": [{"text": {"content": channel}}, {"text": {"content": "1M"}}]}]
            }}}},
        }})
    }

    fn youtube_page(rows: Vec<Value>) -> String {
        let data = json!({
            "contents": {"twoColumnBrowseResultsRenderer": {"tabs": [{"tabRenderer": {"content": {"sectionListRenderer": {"contents": [
                {"itemSectionRenderer": {"contents": rows}}
            ]}}}}]}},
            "metadata": {"playlistMetadataRenderer": {"title": "Tides"}},
        });
        format!("<script nonce=\"x\">var ytInitialData = {data};</script><script>var a = 1;</script>")
    }

    #[tokio::test]
    async fn youtube_videos_become_songs() {
        let found = answered(YOUTUBE, 200, &youtube_page(vec![
            video("Low Tide", "Mira Vale - Topic", Some("3:55")),
            video("Mira Vale - Paper Boats (Official Video)", "Mira Vale", Some("1:00:01")),
            video("Lanterns [Lyric Video] - Mira Vale, Someone", "Mira Vale", Some("4:00")),
            video("Harbor - Live", "Mira Vale", Some("4:01")),
            video("[Private video]", "", None),
        ])).await.unwrap();
        assert_eq!(found.name, "Tides");
        assert_eq!(
            found.songs,
            [
                song("Low Tide", "Mira Vale", None, Some(235.0)),
                song("Paper Boats", "Mira Vale", None, Some(3601.0)),
                song("Lanterns", "Mira Vale", None, Some(240.0)),
                song("Harbor - Live", "Mira Vale", None, Some(241.0)),
            ]
        );
        assert_eq!(found.cut, None);

        let mut rows: Vec<Value> = (0..100).map(|n| video(&format!("Song {n}"), "A", Some("1:00"))).collect();
        rows.push(json!({"continuationItemViewModel": {}}));
        assert_eq!(answered(YOUTUBE, 200, &youtube_page(rows)).await.unwrap().cut, Some(Cut { first: 100, of: None }));
    }

    #[tokio::test]
    async fn three_thousand_songs_of_deezer_come_in_parts() {
        let server = MockServer::start().await;
        let get = |at: &str| Mock::given(method("GET")).and(path(at.to_string()));
        get("/playlist/908622995")
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"title": "En mode 60", "nb_tracks": 3000, "tracks": {"data": []}})))
            .mount(&server)
            .await;
        for index in [0, 1000, 2000] {
            let rows: Vec<Value> = (index..index + 1000)
                .map(|n| json!({"title": format!("Song {n}"), "isrc": "GBUM71505902", "duration": 429, "artist": {"name": "Mira Vale"}, "album": {"title": "Harbor"}}))
                .collect();
            get("/playlist/908622995/tracks")
                .and(query_param("index", index.to_string()))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": rows, "total": 3000})))
                .expect(1)
                .mount(&server)
                .await;
        }
        let found = fetch(&aurora_core::proxy::direct().build().unwrap(), &server.uri(), &link(DEEZER)).await.unwrap();
        assert_eq!((&found.name[..], found.songs.len(), found.cut), ("En mode 60", 3000, None));
        let last = Entry { isrc: Some("GBUM71505902".into()), ..song("Song 2999", "Mira Vale", Some("Harbor"), Some(429.0)) };
        assert_eq!(found.songs[2999], last);
    }

    #[tokio::test]
    async fn a_private_list_is_said_to_be_one() {
        let spotify = "<script id=\"__NEXT_DATA__\" type=\"application/json\">{\"props\":{\"pageProps\":{\"status\":404,\"title\":\"Page not found\"}}}</script>";
        let youtube = "<script>var ytInitialData = {\"alerts\":[{\"alertRenderer\":{\"type\":\"ERROR\"}}]};</script>";
        for (text, status, body) in [
            (SPOTIFY, 200, spotify),
            (SPOTIFY, 404, ""),
            (APPLE, 404, "<html>"),
            (YOUTUBE, 200, youtube),
            (DEEZER, 200, r#"{"error":{"type":"DataException","message":"no data","code":800}}"#),
        ] {
            let refusal = answered(text, status, body).await.unwrap_err();
            assert_eq!(refusal.0, StatusCode::NOT_FOUND, "{text}");
            assert!(refusal.1.contains("private"), "{}", refusal.1);
        }
    }

    #[tokio::test]
    async fn a_changed_page_is_said_to_be_one() {
        let other = youtube_page(vec![json!({"lockupViewModel": {"title": "x"}})]);
        let untitled = spotify_page(json!([{"headline": "Low Tide"}]));
        for (text, body) in [
            (SPOTIFY, "<html>new</html>"),
            (SPOTIFY, "<script id=\"__NEXT_DATA__\">{\"props\":{\"pageProps\":{}}}</script>"),
            (SPOTIFY, "<script id=\"__NEXT_DATA__\">{\"props\":"),
            (SPOTIFY, &untitled[..]),
            (APPLE, "<html>new</html>"),
            (APPLE, "<script id=\"serialized-server-data\">{\"data\":[]}</script>"),
            (YOUTUBE, "<html>new</html>"),
            (YOUTUBE, "<script>var ytInitialData = {\"contents\":{}};</script>"),
            (YOUTUBE, &other[..]),
            (DEEZER, "<html>"),
            (DEEZER, "{\"title\":\"x\"}"),
        ] {
            let refusal = answered(text, 200, body).await.unwrap_err();
            assert_eq!(refusal.0, StatusCode::BAD_GATEWAY, "{text} {body}");
            assert!(refusal.1.starts_with("The list could not be read"), "{}", refusal.1);
        }
    }

    #[tokio::test]
    async fn a_service_that_refuses_or_is_busy_is_not_asked_again() {
        assert!(answered(SPOTIFY, 403, "").await.unwrap_err().1.contains("does not show this list"));
        assert!(answered(SPOTIFY, 429, "").await.unwrap_err().1.contains("is busy"));
        let quota = r#"{"error":{"type":"Exception","message":"Quota limit exceeded","code":4}}"#;
        assert!(answered(DEEZER, 200, quota).await.unwrap_err().1.contains("is busy"));
    }
}
