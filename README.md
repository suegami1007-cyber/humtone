# HumTone

鼻歌をマイクに向かって歌うと、ピアノやギター、バイオリンなどの演奏に変わるWebアプリです。
録音も変換も**ブラウザの中だけ**で行うので、声がサーバーに送られることはありません。依存ライブラリなしです。

## できること

- マイクで録音(最長60秒)、または音声ファイルを読み込む
- 7種類の楽器(ピアノ、ギター、バイオリン、フルート、シンセ、ベース、オルゴール)で再生
- 外れた音を音階に寄せる、全体の音程のずれを直す、リズムを拍に揃える
- ロール(ピアノロール)上で音をドラッグして直す、足す、消す
- WAV と MIDI で書き出す(MIDI は音楽ソフトで好きな音色に差し替え可能)
- マイクがなくても「サンプルの鼻歌」で試せる

## 単一HTMLで使う(いちばん簡単)

`dist/index.html` が、アプリ全体をまとめた1つのHTMLファイルです。CSS も JavaScript もすべて中に入っています。
このファイルを開くだけで使えます。

ただし、マイクは `https` か `localhost` でのみ使えます。`file://` で直接開くと録音はできないので、次のどれかで開いてください。

- GitHub Pages、Firebase Hosting などに置く(https になります)
- `npm start` で `http://localhost:8080/dist/index.html` を開く

## 開発

```sh
git clone <このリポジトリのURL>
cd humtone
npm start        # http://localhost:8080 を開く(ソースをそのまま配信)
npm run build    # dist/index.html を作り直す
npm test         # テストを実行する
```

Node.js 18 以上が必要です。依存パッケージのインストールは不要です。

`src/` を変更したら、`npm run build` で `dist/index.html` を作り直して、一緒にコミットしてください(CI が差分を検出します)。

## Firebase Hosting に置く

```sh
npm install -g firebase-tools
firebase login
firebase init hosting   # 公開フォルダを聞かれたら dist、単一ページ構成かは No でよい
npm run build
firebase deploy --only hosting
```

`firebase.json` は `dist` を公開するよう設定済みです。`firebase init` で設定を上書きするかどうか聞かれたら、既存の `firebase.json` を残してください。

## GitHub Pages に置く

リポジトリの Settings → Pages → Source を「GitHub Actions」にすると、`main` への push で `.github/workflows/pages.yml` がビルドして公開します。

または、`dist/index.html` だけを GitHub のリポジトリにコミットしておき、Settings → Pages で `dist` フォルダから公開する方法もあります。

## 仕組み

```
マイク → ピッチ検出 (YIN) → 音符化 → 音階補正・クオンタイズ → 楽器で再生 / WAV・MIDI 書き出し
```

| ファイル | 役割 |
| --- | --- |
| `src/pitch.js` | YIN アルゴリズムによるピッチ検出 |
| `src/notes.js` | ピッチ列から音符への分割、音階補正、キーとテンポの推定、クオンタイズ |
| `src/instruments.js` | Web Audio API で作った楽器(サンプル音源なし) |
| `src/midi.js`, `src/wav.js` | MIDI / WAV の書き出し |
| `src/app.js` | 画面の制御(録音、ロール編集、再生) |
| `src/recorder-worklet.js` | マイク入力を取り込む AudioWorklet |
| `src/demo.js` | テストとサンプル用の鼻歌合成 |
| `scripts/build.mjs` | `src/` を1つの HTML にまとめる |

`pitch.js`、`notes.js`、`midi.js`、`wav.js` は DOM に依存しない純粋な関数なので、Node でそのままテストできます。

## 今の限界と、次にやりたいこと

- **単音のメロディのみ**です。和音や複数人の声は扱えません。
- 楽器の音はすべて合成です。本物の楽器らしさを上げるなら、SoundFont などのサンプル音源への差し替えが次の一歩です。
- ピッチ検出は古典的な YIN です。ノイズが多い環境では [Basic Pitch](https://github.com/spotify/basic-pitch) のような機械学習モデルのほうが強いので、差し替え候補です。
- 楽器の聴こえ方はブラウザで耳で確認してください。自動テストで確認しているのは、音程・音符化・書き出しの正しさと、Web Audio API の呼び出しが壊れていないことです。
- 追加したい機能: 複数トラックの重ね録り、コード進行の自動付け、リアルタイム変換。

## ライセンス

MIT
