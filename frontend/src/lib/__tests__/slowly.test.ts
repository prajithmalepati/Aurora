import { expect, it } from "vitest"
import { slowly } from "../slowly"

it("asks two at once, the others in turn, and goes on after a failure", async () => {
  const begun: string[] = []
  const ends = new Map<string, (fail?: boolean) => void>()
  const ask = (name: string) => () => {
    begun.push(name)
    return new Promise<string>((done, failed) => ends.set(name, (fail) => (fail ? failed(new Error(name)) : done(name))))
  }
  const answers = ["a", "b", "c", "d"].map((name) => slowly(ask(name)))
  const urgent = slowly(ask("next song"), { first: true })
  expect(begun).toEqual(["a", "b"])
  ends.get("b")!(true)
  await expect(answers[1]).rejects.toThrow("b")
  expect(begun).toEqual(["a", "b", "next song"])
  ends.get("a")!()
  ends.get("next song")!()
  expect([await answers[0], await urgent]).toEqual(["a", "next song"])
  expect(begun).toEqual(["a", "b", "next song", "c", "d"])
  ends.get("c")!()
  ends.get("d")!()
})
