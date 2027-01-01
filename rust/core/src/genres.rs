//! Genres as the tags of files write them: several in one text, and the same one in the language of the shop it is from.

use std::collections::HashMap;
use std::sync::LazyLock;

/// One genre a line: what it is called here, then what else it is called. Only names that mean the same everywhere.
const NAMES: &str = "\
pop|поп|поп-музыка|ポップ|ポップス|팝|流行|musique pop|popmusik|muzyka pop
rock|рок|рок-музыка|ロック|록|摇滚|搖滾|rockmusik|musique rock
hard rock|хард-рок|хард рок|ハードロック
metal|металл|метал|メタル|메탈|金属
punk|панк|パンク|펑크록
indie|инди|インディー|인디
indie rock|инди-рок|инди рок|indie-rock
indie pop|инди-поп|инди поп|indie-pop
alternative|альтернатива|альтернативная музыка|alternativa|música alternativa|alternatif|alternativ|musique alternative|alternative musik|alternatywa|alternatywna|muzyka alternatywna|オルタナティブ|オルタナティヴ|얼터너티브|另类
hip hop|hip-hop|hiphop|хип-хоп|хип хоп|ヒップホップ|힙합|嘻哈
rap|рэп|ラップ|랩|说唱
r&b|rnb|r'n'b|r n b|r and b
soul|соул|ソウル|소울|灵魂乐
funk|фанк|ファンク
blues|блюз|ブルース|블루스|蓝调
jazz|джаз|ジャズ|재즈|爵士|爵士乐
folk|фолк|фолк-музыка|フォーク|포크|民谣
country|кантри|カントリー|컨트리|乡村
reggae|регги|レゲエ|레게|雷鬼
disco|диско|ディスコ|디스코
dance|танцевальная музыка|ダンス|댄스|舞曲|musique dance|tanzmusik
electro|электро|エレクトロ
electronic|electronica|электронная музыка|электроника|électronique|musique électronique|elektronisch|elektronische musik|electrónica|música electrónica|eletrônica|música eletrônica|eletrónica|elettronica|musica elettronica|elektroniczna|muzyka elektroniczna|elektronik|エレクトロニック|일렉트로닉|电子|電子
techno|техно|テクノ|테크노
house|хаус|ハウス|하우스
trance|транс|トランス
ambient|эмбиент|アンビエント|앰비언트
classical|classical music|классика|классическая музыка|klassik|klassische musik|classique|musique classique|clásica|música clásica|clássica|música clássica|classica|musica classica|klassiek|klassieke muziek|klasyka|klasyczna|muzyka klasyczna|klasik|クラシック|클래식|古典|古典音乐
instrumental|инструментальная музыка|instrumentale|インストゥルメンタル|연주곡
soundtrack|саундтрек|саундтреки|bande originale|bandes originales|banda sonora|bandas sonoras|colonna sonora|colonne sonore|trilha sonora|trilhas sonoras|サウンドトラック|사운드트랙|原声带
film scores|саундтреки к фильмам|музыка из фильмов|filmmusik|musique de film|musiques de films|muzyka filmowa|filmmuziek|映画音楽
films|фильмы|filme|películas|filmes|filmy
games|игры|spiele|juegos|jogos|giochi|jeux vidéo|videospiele|videojuegos|ゲーム|게임
kids|дети|детская музыка|kinder|kindermusik|kinderen|kindermuziek|enfants|musique pour enfants|niños|infantil|crianças|bambini|dla dzieci|çocuk|キッズ|키즈|儿童
asian music|азиатская музыка|musique asiatique|aziatische muziek|asiatische musik|música asiática|musica asiatica|muzyka azjatycka|asya müziği
african music|африканская музыка|musique africaine|afrikaanse muziek|afrikanische musik|música africana|musica africana|muzyka afrykańska
indian music|индийская музыка|musique indienne|indiase muziek|indische musik|música india|música indiana|musica indiana|muzyka indyjska
brazilian music|бразильская музыка|musique brésilienne|braziliaanse muziek|brasilianische musik|música brasileña|música brasileira|musica brasiliana|muzyka brazylijska
latin music|латиноамериканская музыка|musique latine|latijnse muziek|lateinamerikanische musik|música latina|musica latina|muzyka latynoska
world music|музыка мира|musique du monde|wereldmuziek|weltmusik|música del mundo|música do mundo|musica dal mondo|ワールドミュージック|월드뮤직|世界音乐
international pop|международная поп-музыка|pop internationale|pop international|pop internacional|internationaler pop|internationale pop
singer/songwriter|singer & songwriter|singer-songwriter|singer songwriter|シンガーソングライター|싱어송라이터
christmas|рождество|рождественская музыка|weihnachten|noël|navidad|natal|クリスマス|캐럴
anime|аниме|アニメ|애니메이션|动漫
j-pop|jpop|j pop
j-rock|jrock|j rock
k-pop|kpop|k pop|케이팝
bollywood|болливуд|बॉलीवुड|बॉलिवुड
hindi|हिन्दी|हिंदी
telugu|తెలుగు
tamil|தமிழ்
malayalam|മലയാളം
kannada|ಕನ್ನಡ
punjabi|ਪੰਜਾਬੀ
bengali|বাংলা
";

static CALLED: LazyLock<HashMap<&str, &str>> = LazyLock::new(|| {
    let mut called = HashMap::new();
    for line in NAMES.lines() {
        let (here, others) = line.split_once('|').expect("a genre has another name");
        called.extend(others.split('|').map(|other| (other, here)));
    }
    called
});

/// "Rock; Hard Rock/Metal" are three, "Singer/Songwriter" is one.
pub(crate) fn split(text: &str) -> Vec<&str> {
    let mut genres: Vec<&str> = Vec::new();
    for part in text.split([';', '\0']) {
        let mut from = 0;
        for (at, _) in part.match_indices('/') {
            let singer = part[from..at].trim_end().to_lowercase().ends_with("singer");
            if singer && part[at + 1..].trim_start().to_lowercase().starts_with("songwriter") {
                continue;
            }
            genres.push(&part[from..at]);
            from = at + 1;
        }
        genres.push(&part[from..]);
    }
    genres.into_iter().map(str::trim).filter(|genre| !genre.is_empty()).collect()
}

/// The one name for everything a genre is called: "Рок" and "ROCK" are "rock".
pub(crate) fn one_name(genre: &str) -> String {
    let lower = genre.trim().to_lowercase();
    CALLED.get(lower.as_str()).map_or(lower, |name| (*name).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_cut_into_its_genres() {
        assert_eq!(split("Rock; Hard Rock/Metal\0 Pop ;"), ["Rock", "Hard Rock", "Metal", "Pop"]);
        assert_eq!(split("Folk/Singer / Songwriter/Pop"), ["Folk", "Singer / Songwriter", "Pop"]);
        assert_eq!(split("Soul, Funk"), ["Soul, Funk"]);
        assert!(split(" ; /").is_empty());
    }

    #[test]
    fn one_genre_has_one_name_in_every_language() {
        for (names, one) in [
            (["Рок", "ロック", " ROCK "], "rock"),
            (["Азиатская музыка", "Musique asiatique", "Aziatische Muziek"], "asian music"),
            (["Hip-Hop", "hiphop", "Hip Hop"], "hip hop"),
        ] {
            assert!(names.iter().all(|name| one_name(name) == one), "{names:?}");
        }
        assert_eq!(one_name("Synthpop"), "synthpop");
    }

    #[test]
    fn no_name_means_two_genres() {
        let mut seen = std::collections::HashSet::new();
        for name in NAMES.lines().flat_map(|line| line.split('|')) {
            assert!(seen.insert(name), "{name} is there twice");
            assert_eq!(name, name.trim().to_lowercase(), "it would never be found");
        }
    }
}
