// Recipients: typed or picked from the people already written to, each shown as a chip.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "@paulbayfield/ui";
import { api, type Address } from "../lib/api";
import { isEmail, parseAddresses } from "../lib/compose";
import { Face } from "./Face";
import { person } from "./appMenus";

export function AddressField({ label, value, onChange, autoFocus, children }: { label: string; value: Address[]; onChange: (list: Address[]) => void; autoFocus?: boolean; children?: ReactNode }) {
  const [text, setText] = useState("");
  const [found, setFound] = useState<Address[]>([]);
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const q = text.trim();
    if (!q) return setFound([]);
    let live = true;
    const timer = setTimeout(() => {
      api<Address[]>(`/app/contacts?q=${encodeURIComponent(q)}`).then((list) => {
        if (!live) return;
        setFound(list.filter((a) => !value.some((v) => v.address === a.address)));
        setAt(0);
      }, () => {});
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [text, value]);

  const add = (list: Address[]) => {
    onChange([...value, ...list.filter((a) => !value.some((v) => v.address.toLowerCase() === a.address.toLowerCase()))]);
    setText("");
    setFound([]);
  };

  return (
    <div className="field-line" onClick={(e) => e.target === e.currentTarget && input.current?.focus()}>
      <span className="field-label">{label}</span>
      <div className="chips">
        {value.map((a, i) => (
          <span key={a.address} className={`chip${isEmail(a.address) ? "" : " wrong"}`} {...person(a)}>
            {a.name || a.address}
            <button type="button" aria-label={`× ${a.address}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>
              <X size={11} />
            </button>
          </span>
        ))}
        <input
          ref={input}
          autoFocus={autoFocus}
          value={text}
          aria-label={label}
          autoComplete="off"
          inputMode="email"
          onChange={(e) => {
            const v = e.target.value;
            if (/[,;]\s*$/.test(v) && v.trim().length > 1) add(parseAddresses(v));
            else setText(v);
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text/plain");
            if (!/[,;\n<]/.test(pasted.trim())) return;
            e.preventDefault();
            add(parseAddresses(text + pasted));
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" && found.length) setAt((at + 1) % found.length);
            else if (e.key === "ArrowUp" && found.length) setAt((at - 1 + found.length) % found.length);
            else if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || (e.key === "Tab" && text.trim())) {
              if (found[at]) add([found[at]]);
              else if (text.trim()) add(parseAddresses(text));
              else return;
            } else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
            else if (e.key === "Escape" && found.length) {
              setFound([]);
              e.stopPropagation();
            } else return;
            e.preventDefault();
          }}
          onBlur={() => text.trim() && setTimeout(() => add(parseAddresses(text)), 0)}
        />
        {found.length > 0 && (
          <div className="suggestions">
            {found.map((a, i) => (
              <button
                key={a.address}
                type="button"
                className={i === at ? "active" : ""}
                // Before the field loses the focus, and adds what was typed.
                onPointerDown={(e) => {
                  e.preventDefault();
                  add([a]);
                }}
              >
                <Face name={a.name} address={a.address} size={24} />
                <span>{a.name || a.address}</span>
                {a.name && <span className="muted">{a.address}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}
