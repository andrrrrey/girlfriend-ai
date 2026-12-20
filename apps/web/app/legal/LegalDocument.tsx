/**
 * @file app/legal/LegalDocument.tsx
 * @description Серверный рендер юридического документа из блоков content/legal/*.json.
 * Email-адреса и телефон в тексте превращаются в ссылки mailto:/tel:.
 */

import React from "react";
import Link from "next/link";
import type { LegalBlock, LegalDocContent, LegalRun } from "../../lib/legal/docs";

const AUTO_LINK = /([a-z0-9._%+-]+@virtflirt\.ai|\+357 96 204356)/gi;

function autoLink(text: string, keyBase: string): React.ReactNode[] {
  const parts = text.split(AUTO_LINK);
  return parts.map((part, i) => {
    if (i % 2 === 0) return part;
    const href = part.startsWith("+") ? `tel:${part.replace(/\s+/g, "")}` : `mailto:${part}`;
    return (
      <a key={`${keyBase}-${i}`} href={href}>
        {part}
      </a>
    );
  });
}

function renderRuns(runs: LegalRun[], keyBase: string) {
  return runs.map(([text, bold, href], i) => {
    const key = `${keyBase}-${i}`;
    let node: React.ReactNode = href ? text : autoLink(text, key);
    if (href) {
      node = href.startsWith("/") ? (
        <Link key={key} href={href}>
          {text}
        </Link>
      ) : (
        <a key={key} href={href} target="_blank" rel="noopener noreferrer">
          {text}
        </a>
      );
    }
    if (bold) return <strong key={key}>{node}</strong>;
    return <React.Fragment key={key}>{node}</React.Fragment>;
  });
}

/** Группирует подряд идущие пункты списка в один <ul>. */
function renderBlocks(blocks: LegalBlock[]) {
  const out: React.ReactNode[] = [];
  let list: React.ReactNode[] = [];
  const flush = (key: string) => {
    if (list.length) {
      out.push(<ul key={`ul-${key}`}>{list}</ul>);
      list = [];
    }
  };
  blocks.forEach((b, i) => {
    const key = String(i);
    if (b.t === "li") {
      list.push(<li key={key}>{renderRuns(b.r, key)}</li>);
      return;
    }
    flush(key);
    if (b.t === "h2") out.push(<h2 key={key}>{b.x}</h2>);
    else if (b.t === "p") out.push(<p key={key}>{renderRuns(b.r, key)}</p>);
    else if (b.t === "table") {
      const [head, ...rows] = b.rows;
      out.push(
        <div className="legal-table-wrap" key={key}>
          <table className="legal-table">
            <thead>
              <tr>{head.map((h, j) => <th key={j}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>{row.map((cell, j) => <td key={j}>{autoLink(cell, `${key}-${r}-${j}`)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    }
  });
  flush("end");
  return out;
}

export default function LegalDocument({ doc, children }: { doc: LegalDocContent; children?: React.ReactNode }) {
  return (
    <article className="legal-doc">
      {doc.title && <h1>{doc.title}</h1>}
      {doc.version && <div className="legal-version">Version: {doc.version}</div>}
      {renderBlocks(doc.blocks)}
      {children}
    </article>
  );
}
