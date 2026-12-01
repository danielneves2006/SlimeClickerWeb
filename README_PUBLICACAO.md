# Slime Clicker!! — Estúdio de Balanceamento GD (GitHub Pages)

Esta pasta (`WebBalanceSite/`) é um site 100% estático pronto para ser publicado no **GitHub Pages**, com o jogo WebGL ao vivo e o painel completo de balanceamento e testes.

## 1. Como publicar no GitHub Pages
1. Crie um repositório no GitHub (ex.: `slime-clicker-gd`) e suba **todo o conteúdo desta pasta `WebBalanceSite/`** para a raiz da branch `main` (incluindo `index.html`, `styles.css`, `app.js`, `balance.json` e a pasta `webgl/`).
2. No GitHub, vá em **Settings → Pages → Build and deployment**:
   - **Source:** `Deploy from a branch`
   - **Branch:** `main` / `/ (root)`
3. Em ~1 minuto, o site estará no ar em `https://<seu-usuario>.github.io/<seu-repo>/`.

## 2. Como ativar o botão "Salvar Online (Todos)"
1. No GitHub, vá em **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Selecione apenas o repositório do site GD em **Repository access** e dê permissão **Contents: Read and write**.
3. No site publicado, clique no ícone **⚙** no canto superior direito, informe usuário, repositório, branch (`main`), caminho (`balance.json`) e cole o token.
4. A partir daí, sempre que o GD clicar em **Salvar Online (Todos)**, o `balance.json` do GitHub Pages é atualizado automaticamente para qualquer pessoa que abrir o link.

## 3. Como levar o balanceamento para a build Android
1. No site, clique em **Exportar JSON (Android)** para baixar o `balance.json`.
2. No Unity Editor, clique em **Tools → Clickergochi → Importar Balanceamento (JSON) para Android** e selecione o arquivo baixado.
3. Ele será salvo em `Assets/_Project/Resources/Balance/balance.json` e carregado automaticamente na build Android.

## 4. Como atualizar a build WebGL no futuro
No Unity Editor, rode **Tools → Clickergochi → Build WebGL para Site GD** e dê `git push` da pasta `WebBalanceSite/webgl/`.
