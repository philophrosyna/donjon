# Donjon

PWA iPhone de ménage gamifié (JS vanilla, modules ES) + Worker Cloudflare (notifications push).

- `game.js` : logique partagée appli/Worker, aucune donnée personnelle.
- `private/*.json` : quêtes personnelles, **jamais publiées** (gitignore). Envoyées dans le KV du Worker :
  `wrangler kv key put content --path ../private/prologue.json --binding KV --remote` (depuis `worker/`).
- `vapid-private.txt` : clés VAPID locales (gitignore). La clé privée va dans `wrangler secret put VAPID_PRIVATE_KEY`.
- `config.js` : renseigner `API_URL` au déploiement. `worker/wrangler.jsonc` : renseigner l'id du KV.
- Secrets à poser : `ACCESS_CODE`, `VAPID_PRIVATE_KEY`.
- Test local : `python -m http.server 8766` dans ce dossier (sans API_URL, l'appli lit `./private/prologue.json`).
- Saison : prologue 8–18 déc. 2026 ; saison 1 prévue dès le 5 janv. 2027. Pauses préréglées dans `game.js` (emptyState).
- Principes : aucune pénalité, pas de retour d'inspection, le jeudi = simple « passage éclair ».
