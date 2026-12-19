// SPDX-License-Identifier: AGPL-3.0-or-later
// Opening Hewn: the page is empty until its first screen is drawn. This is the page's first module and needs only the
// toolkit and the owner's light or dark, so it runs while the client's other modules are still on their way. When
// opening takes longer than the loader waits, counted from when the browser went here, the loader stands in the middle
// of the window; the first draw takes its place.
import "./app/appearance.js";
import { h, loaderAfter } from "./kit.js";

const app = document.getElementById("app");
loaderAfter((el) => !app.hasChildNodes() && app.appendChild(h("div", { class: "wait-center" }, el)), { size: 80, since: 0 });
