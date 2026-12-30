import { expect, it, vi } from "vitest";
import type { Source } from "@murmur/shared";
import { api } from "../src/api";
import { filterSources, toggleSource } from "../src/Sources";

vi.mock("../src/api", () => ({api:vi.fn()}));

it("filters by provider and PATCHes only the new enable state", async () => {
  const one: Source = {id:"one",kind:"asmrone",name:"在线",delivery:"proxy",enabled:true,lastSuccessAt:null,workCount:12};
  const disk: Source = {...one,id:"disk",kind:"local",enabled:false};
  expect(filterSources([one,disk],"asmrone")).toEqual([one]);
  expect(filterSources([one,disk],"")).toEqual([one,disk]);
  await toggleSource(one);
  await toggleSource(disk);
  expect(vi.mocked(api).mock.calls).toEqual([
    ["/sources/one","PATCH",{enabled:false}],
    ["/sources/disk","PATCH",{enabled:true}],
  ]);
});
