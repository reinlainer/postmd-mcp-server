/**
 * 마크다운이 로컬 경로로 가리키는 이미지를 모은다. 파일 도구가 문서와 같은 요청에 실어 보낸다.
 *
 * 어느 경로를 어느 이미지 주소로 바꿀지는 서버가 정한다. 서버는 본문에 글자 그대로 있는 경로만 바꾸고 맞지 않는 것은
 * 응답에 알린다. 그래서 여기서는 경로를 모으고 그 경로에 파일이 정확히 있는지만 본다. 이름이 같은 다른 파일로 짐작해
 * 맞추지 않는다. 경로는 로컬이면 어디든 읽는다(사용자 결정). 다만 이미지가 아닌 파일은 보내지 않는다 — 남이 준
 * 마크다운이 다른 파일을 가리켜도 그 바이트가 서버로 나가지 않게, 확장자와 파일 앞부분을 보내기 전에 본다.
 *
 * 문서 하나에 30장, 합계 10MB 를 넘으면 하나도 보내지 않는다. 서버도 같은 한도로 거절하지만 그 전에 큰 파일을 읽어
 * 보내지 않으려는 것이다.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_IMAGES = 30;
export const MAX_TOTAL_BYTES = 10 * 1024 * 1024;

const EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);

/**
 * 본문에 적힌 이미지 경로를 적힌 그대로, 처음 나온 순서로 돌려준다. 코드 블록과 코드 조각 안은 보지 않는다.
 * 마크다운 이미지, 이미지가 쓰는 참조 정의, HTML 의 img src 를 본다.
 */
export function findImagePaths(markdown) {
  const text = withoutCode(String(markdown ?? ""));
  const found = [];
  const add = (dest) => {
    if (dest !== undefined && dest !== null && !found.includes(dest)) found.push(dest);
  };

  // ![alt](<dest> "title") 또는 ![alt](dest "title"). 앞의 역슬래시로 막은 것은 이미지가 아니다.
  const inline = /(^|[^\\])!\[(?:[^\]\\]|\\.)*\]\(\s*(<([^>\n]*)>|((?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))+))/g;
  for (const m of text.matchAll(inline)) add(m[3] !== undefined ? m[3] : m[4]);

  // 참조식 이미지가 쓰는 라벨만 정의에서 찾는다. 링크만 쓰는 정의는 이미지가 아니다.
  const labels = new Set();
  for (const m of text.matchAll(/(^|[^\\])!\[((?:[^\]\\]|\\.)*)\](?:\[((?:[^\]\\]|\\.)*)\])?(?!\()/g)) {
    const label = (m[3] !== undefined && m[3] !== "" ? m[3] : m[2]).trim().toLowerCase().replace(/\s+/g, " ");
    if (label) labels.add(label);
  }
  for (const m of text.matchAll(/^ {0,3}\[((?:[^\]\\]|\\.)+)\]:\s*(<([^>\n]*)>|(\S+))/gm)) {
    const label = m[1].trim().toLowerCase().replace(/\s+/g, " ");
    if (labels.has(label)) add(m[3] !== undefined ? m[3] : m[4]);
  }

  for (const m of text.matchAll(/<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi)) {
    add(m[1] ?? m[2] ?? m[3]);
  }
  return found;
}

/** 웹 주소, data:, //, # 이 아닌 경로. 한 글자 scheme 은 윈도 드라이브(C:\) 로 보고 로컬이다. file: 도 로컬이다. */
export function isLocalPath(dest) {
  const value = String(dest ?? "").trim();
  if (!value || value.startsWith("#") || value.startsWith("//")) return false;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(value);
  if (!scheme) return true;
  return scheme[1].length === 1 || scheme[1].toLowerCase() === "file";
}

/**
 * 마크다운 파일이 가리키는 로컬 이미지를 읽는다.
 *
 * @returns {{ images: {path: string, buffer: Buffer, name: string}[], missing: string[], refused: {path: string, reason: string}[] }}
 *   images 는 보낼 것, missing 은 그 경로에 파일이 없는 것, refused 는 파일은 있으나 이미지로 보지 않은 것이다.
 * @throws 30장이나 10MB 를 넘으면. 하나도 보내지 않는다
 */
export async function collectLocalImages(markdownFile, markdown) {
  const baseDir = path.dirname(path.resolve(markdownFile));
  const images = [];
  const missing = [];
  const refused = [];
  const seen = new Map();
  let total = 0;

  for (const dest of findImagePaths(markdown)) {
    if (!isLocalPath(dest)) continue;
    const resolved = await existingPath(baseDir, dest);
    if (!resolved) {
      missing.push(dest);
      continue;
    }
    if (!EXTENSIONS.has(path.extname(resolved).toLowerCase())) {
      refused.push({ path: dest, reason: "not an image file extension (png, jpg, gif, webp, svg)" });
      continue;
    }
    let buffer = seen.get(resolved);
    if (!buffer) {
      buffer = await fs.readFile(resolved);
      if (!looksLikeImage(buffer)) {
        refused.push({ path: dest, reason: "the file content is not PNG, JPEG, GIF, WebP or SVG" });
        continue;
      }
      seen.set(resolved, buffer);
      total += buffer.length;
    }
    images.push({ path: dest, buffer, name: path.basename(resolved) });
  }

  if (seen.size > MAX_IMAGES || total > MAX_TOTAL_BYTES) {
    throw new Error(
      `This document references ${seen.size} local images totalling ${total} bytes; ` +
        `a document may use up to ${MAX_IMAGES} images and 10 MB. Nothing was uploaded.`
    );
  }
  return { images, missing, refused };
}

/** 적힌 경로에 파일이 있으면 그 절대 경로. %20 같은 퍼센트 인코딩은 같은 경로를 URL 로 적은 것이라 풀어서도 본다. */
async function existingPath(baseDir, dest) {
  const raw = dest.trim();
  const candidates = [];
  if (/^file:/i.test(raw)) {
    try {
      candidates.push(fileURLToPath(raw));
    } catch {
      return null;
    }
  } else {
    candidates.push(raw);
    if (/%[0-9A-Fa-f]{2}/.test(raw)) {
      try {
        candidates.push(decodeURIComponent(raw));
      } catch {
        // 풀 수 없는 인코딩이면 적힌 그대로만 본다.
      }
    }
  }
  for (const candidate of candidates) {
    const full = path.resolve(baseDir, candidate);
    try {
      const st = await fs.stat(full);
      if (st.isFile()) return full;
    } catch {
      // 없으면 다음 후보를 본다.
    }
  }
  return null;
}

function looksLikeImage(b) {
  if (b.length >= 8 && b[0] === 0x89 && b.toString("latin1", 1, 4) === "PNG") return true;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true;
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.toString("latin1", 0, 6))) return true;
  if (b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return true;
  const head = b.toString("utf8", 0, Math.min(b.length, 1024)).replace(/^\uFEFF/, "").trimStart();
  return /^(<\?xml[\s\S]*?\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/.test(head);
}

/** 코드 블록과 코드 조각을 같은 길이의 공백으로 바꾼다. 그 안의 이미지 문법을 찾지 않으려는 것이다. */
function withoutCode(text) {
  const blank = (s) => s.replace(/[^\n]/g, " ");
  return text
    .replace(/^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\2[`~]*[ \t]*(?=\n|$)|$)/gm, blank)
    .replace(/(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, blank);
}
