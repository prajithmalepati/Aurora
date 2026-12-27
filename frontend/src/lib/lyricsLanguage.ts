import { hasKana, hasWords, langOf } from "@/lib/lyrics"
import type { IndicLanguage } from "@/lib/translate/indic"

/** The languages the words can be translated from. `indic`: Telugu, Hindi and Tamil, which one model reads. */
export type TranslatorId = "ja" | "ko" | "ru" | "es" | "zh-Hans" | "zh-Hant" | "indic"

/** Common characters that only the simplified or only the traditional script has. */
const SIMPLIFIED = new Set("爱们个这来时为说对会过还没从让给谁问话语听声见觉梦飞风云阳阴泪伤记忆难离开关门间闭闪闷闲静远边连运进选迟违转轻辆车辈红绿蓝纯纸线细终结绝经绕继续缘编缠缝纷纪约级纵练组织绍绵网罗万与东丝丢两严丧丰临丽举义乌乐乔习乡书买乱争亏亚产亲亿仅仪价众优伞伟传伦伪体佣侠侣侧俩债倾偿储儿兑党兰兴养兽内冈册写军农冲决况冻净凉减凑凤凭凯击刘则刚创删别剑剧劝办务动励劲劳势匀华协单卖卢卫厂厅历厉压厌厕厨县双发变叙叶号叹吓吗吨启吴呐呕员呜咏响哑唤啸喷嘱团园围国图圆圣场坏块坚坛坝坟坠垄垒垫尘墙壮壶处备复够头夹夺奋奖妆妇妈娇娱婴婶孙学宁宝实宠审宪宫宽宾寝寻导寿将尔尝尽层屉届属岁岂岗岛岭峡币帅师帐帘带帮库应庙废广庆张弥弯弹强归录彻径忧怀态怜总恋恳恶恼悦悬惊惧惨惯愤愿懒戏战户扑执扩扫扬扰抚抛抢护报担拟拥择挂挡挣挤挥捞损换据掷摄摆摇撑敌数斗断无旧旷显晒晓晕暂术机杀杂权条杨极构枪柜标栋栏树样桥检楼欢欧残毁毕毙气汇汉汤沟泽洁洒浅测济浏浑浓涂涛润涨渐渔温湾湿满滚滞滥滨滩灭灯灵灾炉点炼烁烂烛烟烦烧热焕爷牵犹狈独狭狮狱猎猫献玛环现珑琐电画畅疗疯痒皱盏盐监盖盗盘睁矫矿码砖确碍礼祸种积称稳穷窃窍窜窝竖竞笔笼筑签简篮类粮纠纤绪绽缓罚职联聪肃肠肤肿胀胁胆胜脉脏脑脚脱脸腾舰艰艳艺节芦苍苏苹范茎荐荡荣药莲获萝营萧蒋虏虑虚虫虽蚀蚁蛮蜡补装袭裤观规视览觅订认讨训议讯讲许论设访证评识诉词译试诗诚详误诱请诸读课调谅谈谊谋谎谜谢谱贝负贡财责贤败货质贩贪贫购贯贱贴贵费贺贼资赌赏赐赔赖赚赛赞赠赢赶趋跃踪躯轨轮软载较输辞达迁迈迹适递逻遗邓邮邻郑酱释针钉钓钟钢钥钩钱钻铁铃铜银铺链销锁锅锈错锦键镇镜长闯闹闻阁队阶际陆陈险随隐雾韩页顶顺须顽顾顿预领颇频颗题颜额颤飘饭饮饰饱饼馆马驰驱驶驻驾骂骄骑骗骚鱼鲜鸟鸡鸣鸭鸽鹅鹰麦黄龄龙龟")
const TRADITIONAL = new Set("妳麼裡裏後於隻鬆愛們個這來時為說對會過還沒從讓給誰問話語聽聲見覺夢飛風雲陽陰淚傷記憶難離開關門間閉閃悶閑靜遠邊連運進選遲違轉輕輛車輩紅綠藍純紙線細終結絕經繞繼續緣編纏縫紛紀約級縱練組織紹綿網羅萬與東絲丟兩嚴喪豐臨麗舉義烏樂喬習鄉書買亂爭虧亞產親億僅儀價眾優傘偉傳倫偽體傭俠侶側倆債傾償儲兒兌黨蘭興養獸內岡冊寫軍農衝決況凍淨涼減湊鳳憑凱擊劉則剛創刪別劍劇勸辦務動勵勁勞勢勻華協單賣盧衛廠廳歷厲壓厭廁廚縣雙發變敘葉號嘆嚇嗎噸啓吳吶嘔員嗚詠響啞喚嘯噴囑團園圍國圖圓聖場壞塊堅壇壩墳墜壟壘墊塵牆壯壺處備復夠頭夾奪奮獎妝婦媽嬌娛嬰嬸孫學寧寶實寵審憲宮寬賓寢尋導壽將爾嘗盡層屜屆屬歲豈崗島嶺峽幣帥師帳簾帶幫庫應廟廢廣慶張彌彎彈強歸錄徹徑憂懷態憐總戀懇惡惱悅懸驚懼慘慣憤願懶戲戰戶撲執擴掃揚擾撫拋搶護報擔擬擁擇掛擋掙擠揮撈損換據擲攝擺搖撐敵數鬥斷無舊曠顯曬曉暈暫術機殺雜權條楊極構槍櫃標棟欄樹樣橋檢樓歡歐殘毀畢斃氣匯漢湯溝澤潔灑淺測濟瀏渾濃塗濤潤漲漸漁溫灣濕滿滾滯濫濱灘滅燈靈災爐點煉爍爛燭煙煩燒熱煥爺牽猶狽獨狹獅獄獵貓獻瑪環現瓏瑣電畫暢療瘋癢皺盞鹽監蓋盜盤睜矯礦碼磚確礙禮禍種積稱穩窮竊竅竄窩竪競筆籠築簽簡籃類糧糾纖緒綻緩罰職聯聰肅腸膚腫脹脅膽勝脈髒腦腳脫臉騰艦艱艷藝節蘆蒼蘇蘋範莖薦蕩榮藥蓮獲蘿營蕭蔣虜慮虛蟲雖蝕蟻蠻蠟補裝襲褲觀規視覽覓訂認討訓議訊講許論設訪證評識訴詞譯試詩誠詳誤誘請諸讀課調諒談誼謀謊謎謝譜貝負貢財責賢敗貨質販貪貧購貫賤貼貴費賀賊資賭賞賜賠賴賺賽贊贈贏趕趨躍蹤軀軌輪軟載較輸辭達遷邁跡適遞邏遺鄧郵鄰鄭醬釋針釘釣鐘鋼鑰鈎錢鑽鐵鈴銅銀鋪鏈銷鎖鍋鏽錯錦鍵鎮鏡長闖鬧聞閣隊階際陸陳險隨隱霧韓頁頂順須頑顧頓預領頗頻顆題顏額顫飄飯飲飾飽餅館馬馳驅駛駐駕罵驕騎騙騷魚鮮鳥雞鳴鴨鴿鵝鷹麥黃齡龍龜")

/** A letter that Russian does not have, or the hard sign as Bulgarian uses it. */
const NOT_RUSSIAN = /(?![а-яё])\p{sc=Cyrillic}|ъ(?![еёюя])/iu
/** Russian cannot do without these for long; Bulgarian has none of them. */
const RUSSIAN = /[ыэё]|ь(?!о)/i

/** Words and endings that Marathi or Nepali has and Hindi does not, and small words that only Hindi has. */
const NOT_HINDI = [
  /ळ|च्या/u,
  /[^च]्छ(ु|न्|ौ|ौं)?$/u,
  new RegExp(`^(${[
    "आहे आहेस आहेत आहोत आणि नाही मला तुला मी माझा माझी माझे माझ्या तुझा तुझ्या आम्ही तुम्ही आपण काय कसा कशी कसे नको कुठे कधी असा असे झाला झाली झाले गेला गेली गेले",
    "छ छन् छु छौ छौं छैन छैनन् थियो थिए मेरो तेरो तिम्रो हाम्रो मलाई तिमी तिमीलाई म यो त्यो पनि भने अनि किन कसरी हामी उनी र",
  ].join(" ").replaceAll(" ", "|")})$`, "u"),
]
const HINDI = new Set("है हैं हूँ हूं था थे थी में मैं से और नहीं मेरा मेरे मेरी तेरा तेरे तेरी मुझे तुझे मुझको तुझको हम तुम वो क्या भी रहा रहे रही गया गई गए कोई कुछ".split(" "))

/** A dot under one of these, for sounds of borrowed words: Marathi and Nepali do not write it. */
const HINDI_DOT = /[कखगजफ]\u093c/u

/** What the words of a line in Devanagari speak for; undefined where they leave it open. */
function devanagariLanguage(line: string): "hi" | "another" | undefined {
  const words = line.normalize("NFC").match(/[\p{L}\p{M}]+/gu) ?? []
  const other = words.filter((w) => NOT_HINDI.some((sign) => sign.test(w))).length
  const hindi = words.filter((w) => HINDI.has(w) || HINDI_DOT.test(w)).length
  return other > hindi ? "another" : hindi > other ? "hi" : undefined
}

/** Small words by which languages in Latin letters are told apart. One that several of them have stands in each. */
const SMALL_WORDS = Object.entries({
  es: "el los las y pero muy es una del al con que en hay estoy soy eres está están donde dónde cuando cuándo siempre nunca nada ni sin hasta por para porque también quiero quieres tengo tienes puedo hoy ayer mañana nadie ya aquí así otra otro vez mis tus sus tan aunque desde entonces qué cómo quién fue era mucho esta este eso esa solo sólo un de la lo se te me mi su si sé más no a tu tú yo le nos",
  pt: "o os a as um uma não você eu meu minha teu tua com sem mas muito é são está do da dos das na no ao pra para por que de em ele ela isso quando também até e ou foi vou mais se te me nunca nada sempre",
  gl: "o os a as un unha non eu meu miña teu con sen pero moi é do da dos das na no ao para por que de en el ela iso cando tamén ata e ou foi vou máis hai se te me nunca nada sempre",
  it: "il gli che di è non per sono della del dei una un io mio mia tuo tua questo perché più anche ma se ti lo la e ed nel nella sei ho hai cosa senza come quando dove sempre ogni noi così al alla con si mi c'è sulla",
  fr: "le les des du et je est dans pas une un pour ne qui que sur mon ma ton ta il elle nous vous avec moi toi au aux ce mais où on tu es la de se te me en y a tout sous c'est j'ai",
  ca: "i amb els el les per però jo meu meva tinc aquest aquesta què que molt quan sense dels del als al més ets nit et em res són vull ara un una la de es és no a hi ha pel si tu en com",
  ro: "și nu în să cu e mai pe din este o un la de ca sunt eu tu mă te se ce când",
  de: "und der die das nicht du ist ein eine mein dein ich wir es den dem auf mit zu im am an",
  hr: "je i u na se da ne mi ti si su sam za od do kad ali samo moja tvoja moj tvoj što sve bez te me ja nije još sad smo ovo gdje kao",
  eo: "la mi vi li ni estas kaj en de al ne mia via kun por sed kiel kie tiu kiu ke se jam nun ĝi ŝi",
  tl: "ang ng sa mga ko mo na ay ako ikaw ka at pa hindi kung lang si may pero",
  romaji: "wa ga no ni wo o mo de kimi boku kara nai yo ne to e made",
  en: "the and you to of my is it in we your on for with that be are was this not don't so all but when what just like have i i'm it's me no a at there does by",
}).map(([language, words]) => [language, new Set(words.split(" "))] as const)

/** The language of a line in Latin letters by its small words; undefined where they leave it open. */
function latinLanguage(line: string): { language?: string; hits: number } {
  if (/[¿¡]/.test(line)) return { language: "es", hits: 3 }
  const foreign = /(?![a-záéíóúüñ])\p{sc=Latin}/iu.test(line)
  const words = line.toLowerCase().replaceAll("’", "'").match(/[\p{L}']+/gu) ?? []
  let best: { language?: string; hits: number } = { hits: 0 }
  for (const [language, small] of SMALL_WORDS) {
    if (language === "es" && foreign) continue
    const hits = words.filter((w) => small.has(w)).length
    if (hits > best.hits) best = { language, hits }
    else if (hits === best.hits) best.language = undefined
  }
  // letters that Spanish does not have say as much as a word
  return best.hits === 0 && foreign ? { language: "another", hits: 1 } : best
}

const NEAR_SPANISH = ["pt", "gl", "it", "fr", "ca", "hr", "eo", "another"]

/** What language a song is in, if it is one that can be translated for certain, and which of its lines are. */
export function lyricsLanguage(lines: readonly string[]): { language: TranslatorId | null; from?: IndicLanguage; wanted: boolean[] } {
  const none = { language: null, wanted: lines.map(() => false) }
  let spanishHits = 0
  const told = lines.map((line) => {
    if (!hasWords(line)) return undefined
    const script = langOf(line, false)
    if (script) return script
    const { language, hits } = latinLanguage(line)
    if (language === "es") spanishHits += hits
    return language
  })
  const count = (language: string) => told.filter((t) => t === language).length
  // Japanese has kana in most lines; a single one in a Chinese song is an ornament
  if (count("ja") * 3 >= count("zh")) told.forEach((t, i) => t === "zh" && (told[i] = "ja"))

  const languages = new Set(told.filter((t) => t !== undefined))
  const [first, second] = [...languages].map((l) => [l, count(l)] as const).sort((a, b) => b[1] - a[1])
  if (!first || first[1] === second?.[1]) return none
  const most = first[0]
  const wanted = told.map((t) => t === most)
  const text = lines.filter((_, i) => wanted[i]).join("\n")

  switch (most) {
    case "ja":
      return hasKana(text) ? { language: "ja", wanted } : none
    case "ko":
      return { language: "ko", wanted }
    case "zh": {
      const score = [...text].reduce((n, c) => n + (TRADITIONAL.has(c) ? 1 : SIMPLIFIED.has(c) ? -1 : 0), 0)
      return { language: score > 0 ? "zh-Hant" : "zh-Hans", wanted }
    }
    case "ru":
      return RUSSIAN.test(text) && !NOT_RUSSIAN.test(text) ? { language: "ru", wanted } : none
    case "es": {
      const near = NEAR_SPANISH.reduce((n, l) => n + count(l), 0)
      if (spanishHits < 4 || near * 3 > first[1]) return none
      return { language: "es", wanted: lines.map((line, i) => hasWords(line) && told[i] !== "en" && !langOf(line, false)) }
    }
    case "te":
    case "ta":
      return { language: "indic", from: most, wanted }
    case "hi": {
      // most short lines say nothing, and a dozen languages are written like this: some have to say that it is Hindi
      const signs = lines.map((line, i) => (wanted[i] ? devanagariLanguage(line) : undefined))
      const others = signs.filter((s) => s === "another").length
      if (others >= signs.filter((s) => s === "hi").length) return none
      return { language: "indic", from: "hi", wanted: wanted.map((w, i) => w && signs[i] !== "another") }
    }
    default:
      return none
  }
}
