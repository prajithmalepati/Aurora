//! yt-dlp goes the way Aurora goes. Alone in its program: the way is one for all of it.

mod common;

use aurora_core::proxy::{self, Proxy};
use aurora_core::scrobble::secrets;
use common::get;
use common::yt_dlp::{ID, fixture};

#[tokio::test]
async fn it_goes_through_the_proxy_and_nowhere_when_aurora_may_not_go_online() {
    let f = fixture(None).await;
    let file = secrets::path_for(f.state.db_path.as_deref().unwrap());
    let search = format!("/api/addons/{ID}/search?q=a");
    proxy::keep(&file, Some(Proxy::parse("socks5://proxy.example:9050", "me", "se cret").unwrap())).unwrap();
    assert_eq!(get(&f.app, &search).await.status, 200);
    let asked = &f.asked()[0];
    assert_eq!(asked["config"], "--proxy \"socks5h://me:se%20cret@proxy.example:9050\"\n");
    let args = asked["args"].to_string();
    assert!(args.contains("\"--config-locations\",\"-\"") && !args.contains("cret"), "{args}");

    std::fs::write(&file, "not to be read").unwrap();
    proxy::load(&file);
    let refused = get(&f.app, &search).await;
    assert_eq!((refused.status.as_u16(), f.asked().len()), (502, 1), "{}", refused.json());
}
