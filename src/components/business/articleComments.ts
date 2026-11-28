import Artalk from "artalk";
import artalkStyles from "artalk/Artalk.css?inline";
import themeStyles from "./ArticleComment.scss?inline";

export function initComments(el: HTMLElement, pageKey: string, pageTitle: string): void {
  const style = document.createElement("style");
  style.textContent = artalkStyles + themeStyles;
  document.head.appendChild(style);

  Artalk.init({
    el,
    darkMode: true,
    pageKey,
    pageTitle,
    server: "https://artalk.backrunner.blog/",
    site: "PrivatePlot",
  });
}
