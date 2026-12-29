import { afterEach, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { AuthPage } from "../src/AuthPage";
import { ErrorBoundary, Toast, Diagnostics } from "../src/ui";
import { clearErrors, exportErrorsText, formatError, getErrors, recordError, subscribeErrors } from "../src/errors";

afterEach(() => {
  clearErrors();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("保留服务端编号、状态与安全的请求地址", () => {
  for (const [code, hint] of Object.entries({
    UNAUTHORIZED:"密码", FORBIDDEN:"MURMUR_CORS_ORIGINS", SSRF_BLOCKED:"MURMUR_ALLOW_FAKE_IP",
    UPSTREAM_ERROR:"上游", ASR_AUTH_FAILED:"密钥", TRANSLATION_NOT_CONFIGURED:"翻译",
    VERSION_CONFLICT:"进度", REVISION_CONFLICT:"刷新", FILE_TOO_LARGE:"大小限制",
  })) expect(formatError({code}).title).toContain(hint);
  const entry = formatError({status:502, data:{code:"UPSTREAM_ERROR", message:"Bad Gateway", requestId:"abc"}});
  expect(entry.detail).toContain("HTTP 502 · UPSTREAM_ERROR · req: abc");
  const network = formatError(new TypeError("Failed to fetch"), {url:"https://music.example/api?ticket=secret"});
  expect(network.title).toContain("无法连接到服务器（https://music.example/api）");
  expect(network.detail).not.toContain("secret");
});

it("仅保留最近 30 条，导出并通知订阅者清空", () => {
  const changed = vi.fn();
  const stop = subscribeErrors(changed);
  for (let i=0; i<31; i++) recordError(formatError("错误编号-" + i));
  expect(getErrors()).toHaveLength(30);
  expect(exportErrorsText()).not.toContain("错误编号-0");
  expect(getErrors()[0].title).toBe("错误编号-30");
  clearErrors();
  stop();
  expect(changed).toHaveBeenCalledTimes(32);
  expect(exportErrorsText()).toBe("");
});

// Minimal host nodes for React DOM in the project's Node-only Vitest environment.
function mount() {
  const doc = Object.assign(new EventTarget(), {
    nodeType:9, querySelector:()=>null, createElement:(tag:string)=>new Host(tag),
    createElementNS:(_:string,tag:string)=>new Host(tag),
    createTextNode:(text:string)=>Object.assign(new Host("text"),{nodeType:3,textContent:text}),
  });
  class Host extends EventTarget {
    nodeType = 1;
    ownerDocument = doc;
    tagName: string;
    nodeName: string;
    style = {};
    attributes: Record<string,string> = {};
    children: Host[] = [];
    parentNode?: Host;
    textContent = "";
    constructor(tag:string) { super(); this.tagName = this.nodeName = tag.toUpperCase(); }
    setAttribute(key:string, value:string) { this.attributes[key] = value; }
    removeAttribute(key:string) { delete this.attributes[key]; }
    appendChild(child:Host) { child.parentNode = this; this.children.push(child); }
    removeChild(child:Host) { this.children = this.children.filter(n=>n!==child); }
    insertBefore(child:Host, before:Host) { child.parentNode = this; this.children.splice(this.children.indexOf(before),0,child); }
    showModal() {}
    all(): Host[] { return [this,...this.children.flatMap(n=>n.all())]; }
    text() { return this.all().map(n=>n.textContent).join(""); }
  }
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window",Object.assign(new EventTarget(),{HTMLIFrameElement:class {}, setTimeout}));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const container = new Host("div");
  const root = createRoot(container as unknown as HTMLElement, {onCaughtError:()=>{}});
  async function fire(target:Host, type="click") {
    const event = new Event(type,{bubbles:true});
    Object.defineProperty(event,"target",{value:target});
    await act(async()=>{ container.dispatchEvent(event); });
  }
  return {root,container,fire};
}

it("登录失败同时显示内联卡与全局通知，诊断视图可以复制和清空", async () => {
  const {root,container,fire} = mount();
  vi.stubGlobal("localStorage",{getItem:()=>"device",setItem:vi.fn()});
  vi.stubGlobal("FormData",class extends FormData { constructor(){ super(); } });
  vi.stubGlobal("fetch",async()=>Response.json({code:"UNAUTHORIZED",message:"Unauthorized",requestId:"login-id"},{status:401}));
  const writeText = vi.fn();
  vi.stubGlobal("navigator",{clipboard:{writeText}});
  await act(async()=>root.render(<><Toast/><AuthPage setup={false} login={vi.fn()}/><Diagnostics/></>));
  await fire(container.all().find(n=>n.tagName==="FORM")!,"submit");
  expect(container.all().find(n=>n.attributes.role==="alert")?.text()).toContain("密码错误");
  expect(container.all().find(n=>n.attributes["data-tone"]==="error")?.text()).toContain("密码错误");
  const click = (label:string)=>fire(container.all().find(n=>n.tagName==="BUTTON" && n.text().includes(label))!);
  await click("错误日志与诊断");
  await click("复制全部诊断信息");
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining("req: login-id"));
  await click("清空日志");
  expect(container.text()).toContain("暂无错误记录");
  await act(async()=>root.unmount());
});

it("React 子组件抛错时展示兜底页", async () => {
  const {root,container} = mount();
  function Broken():never { throw Error("render crash"); }
  await act(async()=>root.render(<ErrorBoundary><Broken/></ErrorBoundary>));
  for (const text of ["页面出错了","render crash","复制诊断信息","重新加载"]) expect(container.text()).toContain(text);
  expect(exportErrorsText()).toContain("render crash");
  await act(async()=>root.unmount());
});

it("音频解码错误显示原始信息并记录，切歌时清除", async () => {
  vi.stubGlobal("window",Object.assign(new EventTarget(),{setInterval,setTimeout}));
  vi.stubGlobal("document",new EventTarget());
  vi.stubGlobal("location",new URL("https://music.example"));
  vi.stubGlobal("Audio",class extends EventTarget {
    src=""; paused=true; pause(){} load(){} removeAttribute(){this.src="";} async play(){}
  });
  const {player} = await import("../src/player/engine");
  player.start([{ephemeral:true,streamPath:"/audio",coverPath:"/art",
    work:{id:"w",title:"雨",vas:[]},track:{id:"t",title:"雨",subtitles:[]}}]);
  await vi.waitFor(()=>expect(player.audio.src).toContain("/audio"));
  Object.assign(player.audio,{error:{code:3,message:"codec unsupported"}});
  player.audio.dispatchEvent(new Event("error"));
  expect(player.errorDetail).toContain("解码失败");
  expect(exportErrorsText()).toContain("codec unsupported");
  player.play();
  expect(player.errorDetail).toBe("");
  player.reset();
});
