# PWA_INSTALL_EXPERIENCE.md

# PWA Install Experience

**Projeto:** app-big-pwa  
**Objetivo:** criar uma experiência white label para incentivar instalação do PWA.

---

## 1. Conceito

O recurso não deve ser tratado apenas como um modal.

Ele deve ser tratado como:

> **Experiência de Instalação do Aplicativo**

A ideia é aumentar a taxa de instalação do PWA com uma abordagem visual, personalizada e integrada à marca do cliente.

---

## 2. Plataformas Suportadas

- Android Chrome
- Android Edge
- Windows Chrome
- Windows Edge
- iPhone Safari
- iPad Safari

---

## 3. Comportamento Android / Windows

Fluxo:

1. usuário acessa o site;
2. sistema aguarda alguns segundos;
3. se `beforeinstallprompt` estiver disponível, exibe o modal;
4. usuário clica em instalar;
5. sistema chama o prompt nativo;
6. se instalado, salva estado local;
7. modal não aparece mais.

---

## 4. Comportamento iOS

No iOS não existe instalação automática via botão.

Fluxo:

1. usuário acessa pelo Safari;
2. sistema aguarda alguns segundos;
3. exibe modal com instruções;
4. orienta:
   - tocar em compartilhar;
   - tocar em “Adicionar à Tela de Início”;
   - abrir pelo ícone instalado;
   - ativar notificações quando disponível.

---

## 5. Regras de Exibição

O modal não deve aparecer se:

- app já está em modo standalone;
- usuário já instalou;
- usuário fechou há menos de 24h;
- navegador não suporta a experiência;
- configuração do admin estiver desativada.

Regras sugeridas:

- delay inicial: 10 segundos;
- repetição: 24 horas;
- fechamento manual: salvar timestamp;
- instalação concluída: salvar permanentemente.

---

## 6. Persistência Local

Chaves sugeridas no `localStorage`:

- `pwa_install_dismissed_at`
- `pwa_install_completed`
- `pwa_install_last_shown_at`
- `pwa_install_platform`

---

## 7. Campos Futuros no Admin

Adicionar no painel:

- ativar/desativar modal;
- delay para aparecer;
- intervalo para reaparecer;
- título Android/Windows;
- mensagem Android/Windows;
- CTA Android/Windows;
- título iOS;
- mensagem iOS;
- lista de benefícios;
- usar cores do tema;
- preview.

Campos futuros no banco:

```sql
install_modal_enabled boolean default false,
install_modal_delay_ms integer default 10000,
install_modal_repeat_hours integer default 24,
install_modal_title text,
install_modal_message text,
install_modal_cta_text text,
install_modal_ios_title text,
install_modal_ios_message text,
install_modal_benefits jsonb,
install_modal_use_theme_colors boolean default true
```

---

## 8. Design White Label

O modal deve usar:

- logo atual;
- nome do app;
- cor primária;
- cor secundária;
- cor de fundo;
- cor de contraste;
- ícone do app.

Evitar cores fixas.

A lógica visual deve adaptar contraste automaticamente para evitar texto ilegível.

---

## 9. Conteúdo Padrão

### Android / Windows

Título:

> Instale nosso aplicativo

Mensagem:

> Tenha acesso mais rápido, receba notificações importantes e aproveite uma experiência melhor.

Benefícios:

- Acesso com um toque
- Mais velocidade
- Notificações importantes
- Experiência de aplicativo

CTA:

> Instalar aplicativo

---

### iOS

Título:

> Instale no seu iPhone

Mensagem:

> Toque em compartilhar no Safari e selecione “Adicionar à Tela de Início”.

Benefícios:

- Acesso direto pela tela inicial
- Experiência mais rápida
- Notificações quando disponíveis
- Visual de aplicativo

CTA:

> Entendi

---

## 10. Eventos de Analytics

Registrar futuramente:

- `modal_shown`
- `modal_dismissed`
- `install_clicked`
- `install_completed`
- `ios_instructions_shown`
- `standalone_opened`
- `prompt_unavailable`

---

## 11. Riscos

- iOS não permite botão de instalação automática;
- prompt Android depende de critérios do navegador;
- Service Worker pode interferir;
- manifest precisa estar correto;
- ícones precisam ter boa qualidade;
- cache pode manter manifest antigo.

---

## 12. Ordem de Implementação Recomendada

1. Documentar o comportamento.
2. Adicionar campos no admin em ambiente seguro.
3. Criar componente visual sem ativar.
4. Criar detecção de plataforma.
5. Criar controle de localStorage.
6. Testar Android.
7. Testar Windows.
8. Testar iOS.
9. Ativar para um cliente teste.
10. Só depois ativar em produção.

## Implementação local V2.1 do SuperKeno

A Central `/instalar` apresenta a identidade do SuperKeno, detecta Android, iOS e modo standalone, trata `beforeinstallprompt` e `appinstalled` e oferece instruções alternativas. O retorno ao launcher usa navegação de documento. O Splash nativo respeita redução de movimento, identifica a ausência de conexão e usa o ícone local de 512 px. O Clube VIP permanece no launcher e usa a configuração do tenant.

Para validar a primeira abertura offline, use um perfil vazio, visite apenas a Central e aguarde o worker v3 preparar `/pwa-offline`, os chunks CSS/JS e o ícone. Desative a rede e abra a raiz. Confirme o Splash estilizado e a mensagem offline. Ao reconectar, verifique que o launcher consulta a configuração e navega uma única vez. Valide a atualização com perfil v2 e os escopos separados dos dois workers. O ensaio inicial usou os ícones vigentes do SuperKeno e simulou o serviço de notificações. Após aplicar os ativos oficiais, a verificação específica confirmou o ícone premium de 512 px no cache e na primeira abertura offline.


## V2.2 — Splash do SuperKeno

O Splash usa a marca transparente e a composição nativa compartilhada pela abertura e pela prévia administrativa. O painel continua aceitando as configurações existentes. O HTML legado fica inerte e seus registros permanecem disponíveis. O logo de contingência é uma derivação proporcional de 800 × 800 px do original da landing. O logo atual que reutiliza o ícone de 512 px dá lugar a essa derivação no Splash. Um logo apropriado configurado posteriormente no painel tem precedência online.

A abertura aguarda uma configuração atual e um destino HTTPS válido. Cada reconexão invalida os dados da conexão anterior. O campo redirectDelayMs passou a definir o tempo de exibição do convite VIP, com janela efetiva de 4 a 20 segundos. O valor público observado de 8000 ms permanece intacto. A espera do SDK é limitada a 1,2 s antes da oferta. A janela do convite só corre enquanto a oferta estiver visível. Quem já se inscreveu, negou, dispensou ou está com notificações desabilitadas segue assim que o fluxo permite.

A ativação por clique aguarda até 45 s pela decisão nativa e até mais 8 s pelo ID ativo e pela confirmação da API. Um evento do SDK, isoladamente, não conclui a abertura nem confirma a inscrição. Se a tentativa não confirmar, a contingência oferece Abrir agora e a abertura automática pode prosseguir após 3 s. Um erro de configuração oferece Tentar novamente. A animação CSS independe da navegação.

O worker principal v4 preserva os escopos, filtros, exclusões de admin/API e CSP. O logotipo local entra na preparação validada de /pwa-offline e usa a mesma URL exata quando offline. O cache mantém o último fallback válido se faltarem recursos do novo build. A atualização chega pelo ciclo normal do worker. O manifest, o ícone de instalação e o worker OneSignal permanecem com as referências existentes.

O cache `superkeno-offline-v4` fica fora do prefixo limpo pelo worker v3. Durante a atualização, o HTML novo tenta o PNG transparente da marca e, se ele falhar, usa o ícone de 512 px já preparado pelo worker anterior. Se faltar um recurso essencial, o worker novo interrompe a instalação e preserva o controlador ativo e o último fallback válido.

Para rollback, use o deployment de Production que corresponde ao baseline `e118955e019868d7fb697cf9ea0935f35d7add24`. Teste o retorno no mesmo perfil, com o cache e a inscrição VIP preservados.

## White Label V2.3

A candidata usa a arquitetura integrada da base df31c62b0351015f5f4855b4ef921475df908a81. A identidade visual é separada dos settings que habilitam a navegação comercial. O Splash usa contingência local e o manifest preserva a identidade de instalação. O worker v5 usa superkeno-offline-v5 e preserva o namespace de rollback superkeno-offline-v4. Os escopos de OneSignal seguem o deployment atual. A homologação neste Preview contempla apenas a sua própria origem.
