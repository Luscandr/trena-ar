# Trena AR (WebXR PWA)

Substituto pessoal, limpo e sem instalação para o **Samsung Medição Rápida** (*Quick Measure*), feito em **WebXR + Three.js + PWA** para rodar direto no **Google Chrome** (ou Samsung Internet) do **Samsung Galaxy S25+**.

## Recursos incluídos
- **Zero instalação de APK:** Basta abrir a URL HTTPS no Chrome e opcionalmente tocar em *"Adicionar à tela inicial"* para usar **offline** como PWA.
- **Distância em tempo real:** Leitura contínua da distância da lente até a superfície na mira.
- **Ponto a ponto, polilinha e área automática ($m^2$):** Snap magnético ao aproximar a mira do ponto inicial para fechar polígonos e calcular área + perímetro.
- **Modo Altura Vertical:** Marque a base no chão/mesa, ative **Vertical** e incline o celular para cima — mede portas, armários e paredes mesmo em superfícies brancas sem textura.
- **Unidades & Ajuste fino:** Alterna entre `cm`, `m`, `mm` e `pol`, com fator de escala opcional (`0.95×` a `1.05×`) e histórico salvo localmente (`localStorage`) com botão de copiar.
- **Simulador 3D integrado:** Permite testar toda a matemática e interface direto no PC antes de abrir no celular.

## Rodando localmente / Testes
```bash
# Rodar testes unitários da matemática 3D
node --test tests/geometry.test.mjs

# Servir localmente (em localhost, WebXR é permitido pelo Chrome)
npx -y serve .
```

## Publicação HTTPS (para abrir no Galaxy S25+)
O WebXR exige contexto seguro (`https://`). Este projeto é 100% estático (sem etapa de build) — basta publicar esta pasta no **GitHub Pages**, **Firebase Hosting** ou **Cloudflare Pages**.
