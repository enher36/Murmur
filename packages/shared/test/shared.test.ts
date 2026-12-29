import { it, expect } from "vitest";
import {
  findCodes,
  identifyCode,
  cleanTitle,
  naturalOrder,
  parseLrc,
  parseSrt,
  parseVtt,
  buildOpenApiDocument,
  PageQuery,
  Source,
} from "../src/index.js";
it("recognizes normalized bounded codes and refuses ambiguity", () => {
  expect(findCodes("ＲＪ０００１２３_rj000123 / Bj0123456789")).toEqual(["RJ000123", "BJ0123456789"]);
  expect(identifyCode("[vj123456]")).toBe("VJ123456");
  for (const s of ["RJ12345", "ARJ123456", "RJ12345678901", "RJ123456a", "RJ123456 BJ123456"])
    expect(identifyCode(s)).toBeNull();
  expect(cleanTitle("01 - [RJ123456] 雨音 (夜) [FLAC].wav")).toBe("雨音 (夜)");
  expect(["CD10/1", "CD2/11", "CD2/2"].sort(naturalOrder)).toEqual(["CD2/2", "CD2/11", "CD10/1"]);
});
it("parses multi-stamp lyrics including global offset", () => {
  expect(parseLrc("[offset:-50]\n[01:01.02][00:01.5]歌")).toEqual([
    { startMs: 1450, endMs: 60970, text: "歌" },
    { startMs: 60970, endMs: 65970, text: "歌" },
  ]);
});
it("normalizes subtitle blocks, skips invalid ranges and comments", () => {
  const expected = [{ startMs: 1234, endMs: 3000, text: "a\nb" }];
  expect(
    parseVtt("WEBVTT\n\nNOTE test\n\ncue\n00:01.234 --> 00:03.000 align:start\n<i>a</i>\nb"),
  ).toEqual(expected);
  expect(
    parseSrt("1\r\n00:00:01,234 --> 00:00:03,000\r\na\r\nb\n\n00:04.000 --> 00:02.000\nbad"),
  ).toEqual(expected);
});
it("produces resolvable API contracts and bounded pages", () => {
  const doc = buildOpenApiDocument();
  expect(doc.openapi).toBe("3.1.0");
  expect(doc.paths["/auth/setup"].post).toBeDefined();
  for (const m of JSON.stringify(doc.paths).matchAll(/#\/components\/schemas\/(\w+)/g))
    expect(doc.components.schemas[m[1]]).toBeDefined();
  for (const m of JSON.stringify(doc).matchAll(/"\$ref":"#\/([^"]+)"/g)) {
    let target: unknown = doc;
    for (const part of m[1].split("/")) target = (target as Record<string, unknown>)[part];
    expect(target).toBeDefined();
  }
  expect(PageQuery.parse({}).limit).toBe(30);
  expect(PageQuery.safeParse({ limit: 101 }).success).toBe(false);
  expect(Source.keyof().options).not.toContain("credentials");
});
