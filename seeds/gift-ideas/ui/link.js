// SPDX-License-Identifier: Apache-2.0
// A gift's link as its row shows it: a web link (http or https) is a link. Anything else kept with a gift shows as
// plain text, so it can't do anything when tapped.
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

export function linkHtml(link) {
  if (!link) return "";
  return /^https?:\/\//i.test(link)
    ? ` <a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Link</a>`
    : ` <span class="sub">${esc(link)}</span>`;
}
