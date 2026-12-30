import { describe, expect, it } from "vitest"
import { modelText, tidy } from "../indic"
import { englishOf } from "../verses"

describe("a line on its way to the model", () => {
  it("says its language, and has its letters moved to Devanagari", () => {
    expect(modelText("పడవ", "te")).toBe("tel_Telu eng_Latn पडव")
    expect(modelText("படகு", "ta")).toBe("tam_Taml eng_Latn पटकु")
    expect(modelText("नाव", "hi")).toBe("hin_Deva eng_Latn नाव")
  })
  it("keeps what is not in its script", () => {
    expect(modelText("పడవ baby 2 கு", "te")).toBe("tel_Telu eng_Latn पडव baby 2 கு")
  })
  it("has spaces round its marks, and no others twice", () => {
    expect(modelText("  నావ,నావ!  ", "te")).toBe("tel_Telu eng_Latn नाव , नाव !")
    expect(modelText("నావ।", "te")).toBe("tel_Telu eng_Latn नाव ।")
    expect(modelText("नाव॥", "hi")).toBe("hin_Deva eng_Latn नाव॥")
  })
  it("loses the signs that only join or part letters on screen", () => {
    expect(modelText("రేడియో\u200cలో\ufeff", "te")).toBe("tel_Telu eng_Latn रेडियोलो")
    expect(modelText("నావ\u200bనావ", "te")).toBe("tel_Telu eng_Latn नाव नाव")
  })
})

describe("a line that came back", () => {
  it("has its apostrophes joined", () => {
    expect(tidy("I can 't sleep , I 'll wait")).toBe("I can't sleep, I'll wait")
    expect(tidy("We ' re late and it 's cold")).toBe("We're late and it's cold")
    expect(tidy("don ’t")).toBe("Don’t")
  })
  it("keeps quotes that are none", () => {
    expect(tidy("She said 'the boat' and 'turn'")).toBe("She said 'the boat' and 'turn'")
  })
  it("starts with a capital", () => {
    expect(tidy("the boat")).toBe("The boat")
    expect(tidy("\"the boat\"")).toBe("\"The boat\"")
    expect(tidy("2nd boat")).toBe("2nd boat")
  })
  it("is one line, also when nothing is in it", () => {
    expect(tidy(" a\nboat ")).toBe("A boat")
    expect(englishOf("one\ntwo", ["the boat", ""].map(tidy).join("\n"))).toEqual(["The boat", null])
  })
})
