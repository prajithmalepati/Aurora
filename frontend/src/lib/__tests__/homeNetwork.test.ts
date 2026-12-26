import { describe, expect, it } from "vitest"
import { travelsUnprotected } from "@/lib/homeNetwork"

describe("travelsUnprotected", () => {
  it("lets addresses of the home network be", () => {
    for (const address of [
      "http://localhost:4533", "http://127.0.0.1:4533", "http://192.168.1.20", "http://10.0.0.2", "http://172.16.0.1", "http://172.31.255.1",
      "http://100.100.1.1", "http://nas", "http://nas.local:4533", "http://music.home.arpa", "http://x.localhost:4533", "http://nas.localdomain", "http://[::1]:4533", "http://[fd12::1]", "http://[fe80::1]",
    ]) expect(travelsUnprotected(address), address).toBe(false)
  })

  it("warns about plain http to anywhere else", () => {
    for (const address of [
      "http://music.example.com", "http://8.8.8.8", "http://172.32.0.1", "http://100.128.0.1", "http://[2001:db8::1]", "http://192.168.1.20.example.com", "http://x.localhost.example.com",
    ]) expect(travelsUnprotected(address), address).toBe(true)
  })

  it("leaves https and what is no address to the server", () => {
    expect(travelsUnprotected("https://music.example.com")).toBe(false)
    expect(travelsUnprotected("music.example.com")).toBe(false)
    expect(travelsUnprotected("")).toBe(false)
  })
})
