import { usePullDown, useShell } from "./mobile";
import { formatError, recordError, getErrors, subscribeErrors, exportErrorsText, clearErrors, type ErrorEntry } from "./errors";
import { Component, useSyncExternalStore, Children, isValidElement, useId, useLayoutEffect, useEffect, useRef, useState, type ReactNode } from "react";
import { TriangleAlert, ChevronDown, X, AudioLines } from "lucide-react";
import { notify, type Tone, api, media, release, report } from "./api";

export function useData<T>(path: string, loader?: () => Promise<T>, poll = 0) {
  const [value, set] = useState<T>();
  const [error, fail] = useState<ErrorEntry>();
  const [version, bump] = useState(0);
  const refresh = () => bump((n) => n + 1);
  useEffect(() => {
    set(undefined);
    fail(undefined);
  }, [path]);
  useEffect(() => {
    let disposed = false,
      timer: number;
    async function run() {
      try {
        const data = await (loader ? loader() : api<T>(path));
        if (!disposed) {
          set(data);
          fail(undefined);
        }
      } catch (e) {
        if (!disposed) fail(recordError(formatError(e, { source: "加载数据", path })));
      }
      if (poll && !disposed) timer = window.setTimeout(run, poll);
    }
    if (path) void run();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [path, version, poll]);
  return {
    value,
    refresh,
    set,
    placeholder: error ? (
      <ErrorBox error={error} retry={refresh} />
    ) : value === undefined ? (
      <Skeleton grid={path.startsWith("/works?") || path.startsWith("/discover/asmrone/works?")} />
    ) : null,
  };
}
export function Cover({ id, path }: { id: string; path?: string }) {
  const [src, set] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let current = "";
    set("");
    media(path ?? "/works/" + id + "/cover", controller.signal)
      .then((s) => {
        if (controller.signal.aborted) release(s);
        else {
          current = s;
          set(s);
        }
      })
      .catch(() => {});
    return () => {
      controller.abort();
      release(current);
    };
  }, [id, path]);
  return (
    <div className="cover">
      <AudioLines size="34%" strokeWidth={1} />
      {src && <img loading="lazy" src={src} alt="" onError={() => set("")} />}
    </div>
  );
}
export function Modal({
  close,
  children,
  title,
}: {
  close: () => void;
  children: ReactNode;
  title: string;
}) {
  const shell = useShell();
  const pull = usePullDown(close);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={close} onClick={e => {
      if (e.target !== e.currentTarget) return;
      const r = e.currentTarget.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
    }}>
      <Toast modal />
      <div className="row sheet-head" {...(shell ? pull : {})}>
        <h2 className="grow">{title}</h2>
        <button type="button" aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>

      {children}
    </dialog>
  );
}
export function Action({
  run,
  children,
  disabled = false,
}: {
  run: () => Promise<unknown>;
  children: ReactNode;
  disabled?: boolean;
}) {
  const [busy, set] = useState(false);
  return (
    <button
      disabled={busy || disabled}
      onClick={() => {
        set(true);
        run()
          .catch(report)
          .finally(() => set(false));
      }}
    >
      {busy ? "处理中…" : children}
    </button>
  );
}

export function Skeleton({grid = false}) {
  return <div role="status" aria-label="加载中" className={grid ? "cards" : "stack"}>
    {Array.from({length: grid ? 6 : 3}, (_, i) => <div key={i} className="vm-skeleton" />)}
  </div>;
}

export function Accordion({title, children, defaultOpen = false}: {title: ReactNode; children: ReactNode; defaultOpen?: boolean}) {
  const [open, toggle] = useState(defaultOpen);
  const id = useId();
  return <div className="accordion">
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => toggle(!open)}>
      {title}<ChevronDown />
    </button>
    <div id={id} className="vm-accordion-body" inert={!open}><div>{children}</div></div>
  </div>;
}

export function SegmentedTabs({items, value, onChange, label}: {
  items: string[]; value: string; onChange: (item: string, button: HTMLButtonElement) => void; label: string;
}) {
  return <div className="segments" role="group" aria-label={label}>
    <i style={{width: 100/items.length+"%", transform: "translateX("+items.indexOf(value)*100+"%)"}} />
    {items.map((item,i) => <button type="button" key={item} aria-pressed={value === item}
      onClick={e => onChange(item, e.currentTarget)} onKeyDown={e => {
        if (!["ArrowLeft","ArrowRight"].includes(e.key)) return;
        e.preventDefault();
        const next = (i + (e.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
        const button = e.currentTarget.parentElement!.querySelectorAll("button")[next];
        onChange(items[next], button);
        button.focus();
      }}>{item}</button>)}
  </div>;
}

export function Select(props: {
  "aria-label": string; name?: string; disabled?: boolean; value?: string | number;
  defaultValue?: string; children: ReactNode; onChange?: (value: string) => void; submit?: boolean;
}) {
  const options = Children.toArray(props.children).filter(child =>
    isValidElement<{value: string | number; children: ReactNode}>(child)
  ).map(({props}) => ({value: String(props.value), label: props.children}));
  const [local, set] = useState(props.defaultValue);
  const value = String(props.value ?? local ?? options[0]?.value);
  const index = options.findIndex(o => o.value === value);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [active, highlight] = useState(-1);
  const open = active >= 0;
  useLayoutEffect(() => {
    if (!open) return;
    const list = menu.current!;
    const button = trigger.current!;
    list.showPopover();
    function position() {
      const r = button.getBoundingClientRect();
      const above = innerHeight - r.bottom < 240 && r.top > innerHeight - r.bottom;
      Object.assign(list.style, {
        minWidth: r.width+"px", left: Math.max(8, Math.min(r.left, innerWidth-list.offsetWidth-8))+"px",
        top: above ? "auto" : r.bottom+5+"px", bottom: above ? innerHeight-r.top+5+"px" : "auto",
        maxHeight: Math.min(300,(above ? r.top : innerHeight-r.bottom)-14)+"px"
      });
    }
    position();
    const outside = (e: Event) => {
      if (!button.parentElement!.contains(e.target as Node)) highlight(-1);
    };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      list.hidePopover();
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    menu.current?.children[active]?.scrollIntoView({block:"nearest"});
  }, [active]);
  function choose(i: number) {
    const next = options[i]?.value;
    highlight(-1);
    if (next === undefined) return;
    set(next);
    field.current!.value = next;
    props.onChange?.(next);
    if (props.submit) field.current!.form?.requestSubmit();
  }
  return <div className="vm-select">
    <input ref={field} type="hidden" name={props.name} value={value} disabled={props.disabled} />
    <button type="button" ref={trigger} role="combobox" aria-label={props["aria-label"]}
      aria-controls={id} aria-expanded={open} disabled={props.disabled || !options.length}
      aria-activedescendant={open ? id+"-"+active : undefined}
      onBlur={() => highlight(-1)}
      onClick={e => {
        e.currentTarget.focus();
        highlight(open ? -1 : Math.max(index,0));
      }}
      onKeyDown={e => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          highlight(-1);
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          const step = e.key === "ArrowDown" ? 1 : -1;
          highlight(((open ? active : Math.max(index,0)) + step + options.length) % options.length);
        } else if (open && (e.key === "Enter" || e.key === " ")) choose(active);
        else return;
        e.preventDefault();
      }}>
      <span>{options[index]?.label ?? props["aria-label"]}</span><ChevronDown />
    </button>
    <div popover="manual" ref={menu} id={id} role="listbox" aria-label={props["aria-label"]}
      className="vm-select-menu" onMouseDown={e => e.preventDefault()}>
      {options.map((o,i) => <div key={o.value} id={id+"-"+i} role="option" aria-selected={index === i}
        data-focus={active === i} onClick={() => choose(i)}>{o.label}{index === i && <b>✓</b>}</div>)}
    </div>
  </div>;
}

export function Toast({modal = false}) {
  const [items, update] = useState<{id:number; message:string; tone:Tone}[]>([]);
  useEffect(() => {
    const timers = new Set<number>();
    const show = (e: Event) => {
      if (Boolean(document.querySelector("dialog[open]")) !== modal) return;
      const {message, tone} = (e as CustomEvent<{message:string; tone:Tone}>).detail;
      const id = window.setTimeout(() => {
        timers.delete(id);
        update(rows => rows.filter(row => row.id !== id));
      }, tone === "error" ? 8000 : 5500);
      timers.add(id);
      update(rows => [...rows.slice(-3), {id, message, tone}]);
    };
    window.addEventListener("notice", show);
    return () => {
      window.removeEventListener("notice", show);
      timers.forEach(id => clearTimeout(id));
    };
  }, [modal]);
  return <div className="vm-toast-stack" aria-live="polite">
    {items.map(item => <button type="button" className="vm-toast" data-tone={item.tone} key={item.id}
      onClick={() => update(rows => rows.filter(row => row !== item))}>
      {item.tone === "error" && <TriangleAlert aria-hidden="true" />}{item.message}
    </button>)}
  </div>;
}

export function ErrorBox({ error, retry, label = "重试" }: {
  error: ErrorEntry; retry?: () => void; label?: string;
}) {
  return <div className="error-box" role="alert">
    <strong>{error.title}</strong>
    <details open={error.source === "页面渲染"}><summary>技术详情</summary>{error.detail}</details>
    {retry && <button type="button" onClick={retry}>{label}</button>}
  </div>;
}

function CopyErrors({label}: {label:string}) {
  const [manual, setManual] = useState("");
  async function copy() {
    const text = exportErrorsText();
    try {
      await navigator.clipboard.writeText(text);
      setManual("");
      notify("诊断信息已复制", "success");
    } catch {
      setManual(text);
    }
  }
  return <>
    <button type="button" onClick={copy}>{label}</button>
    {manual && <label>无法自动复制，请长按复制
      <textarea readOnly value={manual} onFocus={e => e.target.select()} />
    </label>}
  </>;
}

export function Diagnostics() {
  const entries = useSyncExternalStore(subscribeErrors, getErrors, getErrors);
  const [open, show] = useState(false);
  return <>
    <button className="diagnostics" onClick={() => show(true)}><TriangleAlert/>错误日志与诊断
      {!!entries.length && <mark>{entries.length}</mark>}
    </button>
    {open && <Modal title="错误日志与诊断" close={() => show(false)}>
      {entries.length ? <>
        <div className="row"><CopyErrors label="复制全部诊断信息" />
          <button onClick={clearErrors}>清空日志</button></div>
        {entries.map(entry => <article className="log-entry" key={entry.id}>
          <small>{new Date(entry.time).toLocaleString()} · {entry.source}</small>
          <strong>{entry.title}</strong>{entry.detail}
        </article>)}
      </> : <p>暂无错误记录</p>}
    </Modal>}
  </>;
}

export class ErrorBoundary extends Component<{children: ReactNode}, {error?: ErrorEntry}> {
  state: {error?: ErrorEntry} = {};
  static getDerivedStateFromError(error: unknown) {
    return { error: formatError(error, { source: "页面渲染", title: "页面显示异常，请复制诊断信息并重新加载。" }) };
  }
  componentDidCatch() { recordError(this.state.error!); }
  render() {
    const {error} = this.state;
    if (!error) return this.props.children;
    return <div className="auth"><section className="stack">
      <h1>页面出错了</h1>
      <ErrorBox error={error} retry={() => location.reload()} label="重新加载" />
      <CopyErrors label="复制诊断信息" />
    </section></div>;
  }
}
