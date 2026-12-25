import { describe, expect, it } from "vitest"
import { lyricsLanguage } from "@/lib/lyricsLanguage"

const JA = ["紙の舟を川に流した", "窓の外で猫が寝ている", "青い傘", "明日は海まで歩こう", "ラジオの音が小さくなる", "時計"]
const KO = ["종이배가 강을 따라 간다", "창밖에 고양이가 잔다", "내일은 바다까지 걷자", "라디오 소리가 작아진다", "파란 우산 하나", "시계가 멈췄다"]
const HANS = ["纸船顺着小河走", "窗外的猫睡着了", "明天我们走到海边", "收音机的声音变小", "一把蓝色的伞", "山上有风"]
const HANT = ["紙船順著小河走", "窗外的貓睡著了", "明天我們走到海邊", "收音機的聲音變小", "一把藍色的傘", "山上有風"]
const RU = ["Бумажный кораблик плывёт по реке", "За окном уснула кошка", "Завтра мы пойдём к морю", "Радио играет тихо", "Синий зонт у двери", "Часы стоят"]
const ES = ["El barco de papel baja por el río", "Un gato duerme en la ventana", "Mañana vamos hasta el mar", "La radio suena muy bajito", "Hay un paraguas azul en la puerta", "Y el reloj no quiere andar"]
const EN = ["A paper boat goes down the river", "The cat is asleep by the window", "Tomorrow we walk to the sea", "And the radio plays so low", "There is a blue umbrella at my door", "The clock does not want to go"]
const LA = ["Oh oh oh", "La la la", "Na na na na"]

const OTHERS = {
  English: EN,
  Portuguese: ["O barco de papel desce o rio", "Um gato dorme na janela", "Amanhã vamos até o mar", "O rádio toca muito baixinho", "Tem um guarda-chuva azul na porta", "E o relógio não quer andar", "Que saudade de você", "Eu canto para a lua"],
  Italian: ["La barca di carta scende il fiume", "Un gatto dorme sulla finestra", "Domani andiamo fino al mare", "La radio suona molto piano", "C'è un ombrello blu alla porta", "E l'orologio non vuole andare", "Una luna sola", "Canto per te"],
  French: ["Le bateau de papier descend la rivière", "Un chat dort à la fenêtre", "Demain on marche vers la mer", "La radio joue tout bas", "Il y a un parapluie bleu devant la porte", "Et l'horloge ne veut pas marcher", "Tu es la lune", "Je chante sous la pluie"],
  Catalan: ["El vaixell de paper baixa pel riu", "Un gat dorm a la finestra", "Demà anem fins al mar", "La ràdio sona molt baixet", "Hi ha un paraigua blau a la porta", "I el rellotge no vol caminar", "Canta la lluna", "El vent del nord"],
  Galician: ["O barco de papel baixa polo río", "Un gato durme na xanela", "Mañá imos ata o mar", "A radio soa moi baixiño", "Hai un paraugas azul na porta", "E o reloxo non quere andar"],
  German: ["Das Boot aus Papier fährt den Fluss hinab", "Eine Katze schläft am Fenster", "Morgen gehen wir ans Meer", "Das Radio spielt ganz leise", "Es steht ein blauer Schirm an der Tür", "Und die Uhr will nicht mehr gehen"],
  Romanian: ["Barca de hârtie coboară pe râu", "O pisică doarme la fereastră", "Mâine mergem până la mare", "Radioul cântă foarte încet", "E o umbrelă albastră la ușă", "Și ceasul nu vrea să meargă"],
  Tagalog: ["Ang bangkang papel ay nasa ilog", "Tulog ang pusa sa bintana", "Bukas pupunta tayo sa dagat", "Mahina ang tunog ng radyo", "May payong na asul sa pinto", "Pero ayaw ng orasan"],
  "Japanese in Latin letters": ["kami no fune wa kawa e", "neko ga mado de neteiru", "ashita umi made arukou", "rajio no oto ga chiisai", "aoi kasa ga hitotsu", "tokei mo tomaru yo"],
  Ukrainian: ["Паперовий човен пливе рікою", "За вікном заснула кішка", "Завтра ми підемо до моря", "Радіо грає тихо", "Синя парасолька", "Годинник стоїть"],
  Belarusian: ["Папяровы човен плыве па рацэ", "За акном заснула котка", "Заўтра мы пойдзем да мора", "Радыё грае ціха", "Сіні парасон", "Гадзіннік стаіць"],
  Serbian: ["Чамац од папира плови реком", "Мачка спава крај прозора", "Сутра идемо до мора", "Радио свира тихо", "Плави кишобран", "Сат неће да иде"],
  Bulgarian: ["Хартиена лодка плава по реката", "Котката спи до прозореца", "Утре ще вървим до морето", "Радиото свири тихо", "Син чадър до вратата", "Часовникът спря"],
  "Bulgarian without its hard sign": ["Хартиена лодка плава", "Котката спи до прозореца", "Утре ще отидем до морето", "Радиото свири тихо"],
  Hindi: ["कागज़ की नाव नदी में चली", "खिड़की पर बिल्ली सो गई", "कल हम समुद्र तक चलेंगे", "रेडियो धीरे बजता है", "नीली छतरी", "घड़ी रुक गई"],
  Telugu: ["కాగితం పడవ నదిలో వెళ్ళింది", "కిటికీ దగ్గర పిల్లి నిద్రపోయింది"],
}

const of = (lines: string[]) => lyricsLanguage(lines).language

describe("which language a song is in", () => {
  it("tells the ones that can be translated", () => {
    expect([JA, KO, HANS, HANT, RU, ES].map(of)).toEqual(["ja", "ko", "zh-Hans", "zh-Hant", "ru", "es"])
  })
  it("tells plain Spanish without accents or signs", () => {
    expect(of(["Te vas y no vuelves", "Me quedo con la lluvia", "Solo una luz en la calle", "No me digas que es tarde", "Vuelve a casa", "Baila, baila"])).toBe("es")
    expect(of(["Camino por la playa sin ti", "Las olas se llevan mi voz", "Ya no hay nadie en el muelle", "Dime si vas a volver"])).toBe("es")
  })
  it("does not take its near neighbors for it, line by line alike", () => {
    expect(of(["Te amo tanto", "Na praia a noite cai", "Vem dançar comigo", "Não me deixes aqui", "A lua sobre o mar", "Quero ficar com você"])).toBeNull()
    expect(of(["Se me lo dici tu", "La notte è lunga", "No, non te ne andare", "Dimmi di sì", "Con te la vita è un gioco", "Nel cielo una stella"])).toBeNull()
    expect(of(["No me deixis sol", "La nit és llarga", "Vine amb mi", "Una estrella al cel", "Els carrers són buits", "Digue'm que sí"])).toBeNull()
    expect(of(["No, no, no", "Me and you", "Hey baby", "Come on, come on", "Tonight", "Dance with me"])).toBeNull()
  })
  for (const [name, lines] of Object.entries(OTHERS))
    it(`offers nothing for ${name}`, () => expect(of(lines)).toBeNull())
  it("offers nothing where there is nothing to go by", () => {
    for (const lines of [[], [""], ["", " ♪ "], LA, ["Corazón"], ["La luna", "La playa"], ["2 + 2"]]) expect(of(lines)).toBeNull()
  })
  it("goes by what most lines are in", () => {
    expect(of([...JA, ...EN.slice(0, 3)])).toBe("ja")
    expect(of([...EN, ...JA.slice(0, 2)])).toBeNull()
    expect(of([...KO, ...LA, ...LA, ...LA])).toBe("ko")
    expect(of([...ES, ...EN.slice(0, 2), ...LA])).toBe("es")
    expect(of([...EN, ...ES.slice(0, 2)])).toBeNull()
    expect(of([...KO, ...JA.slice(0, 2)])).toBe("ko")
  })
  it("takes Chinese with one Japanese sign for Chinese", () => {
    expect(of([...HANS, "小河の歌"])).toBe("zh-Hans")
  })
  it("reads Chinese without telling characters as simplified", () => {
    expect(of(["山上有月", "水中有花"])).toBe("zh-Hans")
  })
  it("is not misled by empty lines", () => {
    expect(of(["", ...ES.slice(0, 3), "", "", ...ES.slice(3), ""])).toBe("es")
  })
})

describe("which lines are to be translated", () => {
  it("are those in the song's language, characters without kana among them", () => {
    expect(lyricsLanguage(["", ...JA, "la la la", "Paper boats"]).wanted).toEqual([false, true, true, true, true, true, true, false, false])
  })
  it("a line with both is one of them", () => {
    expect(lyricsLanguage([...KO, "안녕 baby"]).wanted.at(-1)).toBe(true)
  })
  it("in a Spanish song, all but the English ones", () => {
    expect(lyricsLanguage([...ES, "Corazón", EN[1], ""]).wanted).toEqual([true, true, true, true, true, true, true, false, false])
  })
  it("are none where nothing is offered", () => {
    expect(lyricsLanguage(EN).wanted).toEqual(EN.map(() => false))
  })
})
