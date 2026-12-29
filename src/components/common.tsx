// Small pieces shared by Mail's views.

import { useRef, useState, type ReactNode } from "react";
import { Copy, Download, FileText, ImageIcon, X, useToast } from "@paulbayfield/ui";
import { isPicture } from "../lib/api";
import { useApp } from "../lib/app";
import { isTauri, saveFile } from "../lib/desktop";
import { useSettings } from "../lib/settings";
import { useMenus } from "./appMenus";
import { cleanEntries } from "./menus";

/** The text of a bit of HTML, for previews. Parsed without loading or running anything. */
export const htmlText = (html: string) => new DOMParser().parseFromString(html.replace(/<(br|\/p|\/div|\/li)[^>]*>/gi, " $&"), "text/html").body.textContent?.replace(/\s+/g, " ").trim() ?? "";

/** An attachment: its picture or type, name and size. */
export function FileCard({ name, type, size, src, href, onRemove, action }: { name: string; type: string; size: number; src?: string; href?: string; onRemove?: () => void; action?: ReactNode }) {
  const { t, f } = useSettings();
  const { openMenu } = useApp();
  const { copy } = useMenus();
  const link = useRef<HTMLAnchorElement>(null);
  const toast = useToast();
  const [broken, setBroken] = useState(false);
  const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1].toUpperCase();
  const save = (e: React.MouseEvent) => {
    if (!isTauri) return;
    e.preventDefault();
    saveFile(href!, name).catch((err: Error) => toast(err.message, "error"));
  };
  const inside = (
    <>
      <span className="file-thumb">
        {src && !broken ? <img src={src} alt="" loading="lazy" onError={() => setBroken(true)} /> : isPicture(type) ? <ImageIcon size={16} /> : ext ? <b>{ext}</b> : <FileText size={16} />}
      </span>
      <span className="file-text">
        <span className="file-name">{name}</span>
        <span className="file-size">{f.bytes(size)}</span>
      </span>
    </>
  );
  return (
    <div
      className="file"
      title={`${name}\n${f.bytes(size)}`}
      onContextMenu={(e) => {
        if (e.shiftKey) return;
        e.preventDefault();
        e.stopPropagation();
        openMenu(
          e.clientX,
          e.clientY,
          cleanEntries([
            { header: name },
            !!href && { label: t("downloadAll"), icon: <Download />, onClick: () => link.current?.click() },
            { label: t("copyName"), icon: <Copy />, onClick: () => copy(name) },
            onRemove && { label: t("removeFile", { name: "" }).trim(), icon: <X />, danger: true, onClick: onRemove },
          ]),
        );
      }}
    >
      {href ? (
        <a ref={link} className="file-main" href={href} download={name} onClick={save}>
          {inside}
        </a>
      ) : (
        <span className="file-main">{inside}</span>
      )}
      {onRemove && (
        <button type="button" className="icon-button small" title={t("removeFile", { name })} onClick={onRemove}>
          <X size={13} />
        </button>
      )}
      {action}
    </div>
  );
}
