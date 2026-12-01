# Test à blanc OpenRouter (shadow)

`src/shadow_openrouter.js` lit ici `prompt-full.md`, `prompt-fast.md` et `wrapper.json`.
Ces fichiers ne sont **pas versionnés** (dépôt public : `wrapper.json` contient des
exemples réels de messages du serveur). Ils vivent dans la checkout de déploiement
et sont copiés dans l'image avec `src/`.

Activation : `SHADOW_OPENROUTER=on` dans `deploy/fly/fly.toml` + secret Fly
`OPENROUTER_API_KEY`. Par défaut : off. Le shadow ne poste jamais rien sur Discord,
il journalise seulement dans `/app/data/shadow-openrouter.jsonl`.
Comparatif : `scripts/shadow-compare.sh --last 50`.
