// がっけんぽ.jp の app-shell.js が、アプリの中でだけ作るもの(ブラウザでは無い)。
//   window.GakkenpoApp   … 1回のログインで3つのサイトに入る・抜ける(app-shell.js)
//   window.GakkenpoRelay … リレーの順番・「#」の読み方・合言葉の確かめ方(app-shell-relay.js。app-shell.js が読み込む)
import type { GakkenpoAppApi, RelayApi } from '@/lib/appRelay';

declare global {
  interface Window {
    GakkenpoApp?: GakkenpoAppApi;
    GakkenpoRelay?: RelayApi;
  }
}

export {};
