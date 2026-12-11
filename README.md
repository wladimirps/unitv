# TudoNoFree — Plataforma de venda de cursos com ID Único

Site de venda de cursos em que **cada compra entrega um ID Único** tirado de um estoque cadastrado pelo administrador, junto com o **PDF do curso** personalizado. Pagamento via **Pix pela AppMax**. Hospedagem no **Cloudflare Pages** com deploy automático a partir do **GitHub**.

| Item | Tecnologia |
|---|---|
| Site (HTML/CSS/JS) | Cloudflare Pages — pasta `public/` |
| API (back-end) | Cloudflare Pages Functions — `functions/api/[[path]].js` |
| Banco de dados | Cloudflare D1 (SQLite gerenciado) — `migrations/` |
| PDFs dos cursos | Cloudflare R2 (privado) |
| Pagamento | AppMax API v1 (Pix) + webhook |
| E-mail com ID + PDF | Resend (opcional) |
| Domínio | tudonofree.com (DNS no Cloudflare) |

Custo de infraestrutura: o plano gratuito do Cloudflare cobre com folga o volume inicial (D1, R2 e Pages têm cotas gratuitas). A AppMax cobra taxa por transação, e o Resend tem plano gratuito de 3.000 e-mails/mês.

---

## 1. Como funciona a proteção contra venda duplicada

Esse é o ponto mais crítico do projeto. As regras ficam em `functions/_lib/estoque.js`.

1. **A reserva acontece quando o Pix é gerado, não quando é pago.** Antes de chamar a AppMax, o sistema reserva 1 código. Sem código disponível, **nenhum Pix é gerado** e o cliente vê "Esgotado". Por isso nunca existem mais Pix pagáveis do que códigos em estoque.
2. **A reserva é atômica.** Um único comando SQL faz `UPDATE ... WHERE id = (SELECT ... LIMIT 1) AND status='disponivel'`. O D1 executa escritas em série, então duas pessoas clicando no mesmo milissegundo nunca recebem o mesmo código.
3. **Travas no banco** (índices únicos):
   - um pedido nunca segura mais de um código;
   - cada usuário tem no máximo 1 Pix pendente por curso (duplo clique ou várias abas não "seguram" o estoque);
   - o mesmo código não pode ser cadastrado duas vezes no mesmo curso.
4. **Expiração automática:** o Pix vale 30 minutos. Depois de 30 + 15 minutos de folga, a reserva é desfeita e o código volta ao estoque.
5. **O pagamento é conferido na AppMax.** O webhook só dispara uma consulta à API (`GET /v1/orders/{id}`). Um webhook falso não libera código.
6. **Idempotência:** se o webhook chegar 3 vezes, o código é entregue e o e-mail é enviado apenas uma vez.
7. **Caso raro, pagamento depois da expiração:** o sistema tenta pegar outro código livre. Se não houver, o pedido fica como **"Pago – aguardando ID"** e aparece um alerta no painel, para você repor estoque ou estornar.

**Testes executados** (`scripts/teste-fluxo.mjs`, 29 verificações, todas aprovadas):
- 20 compradores simultâneos disputando 1 código: 1 Pix gerado e 19 "esgotado";
- 10 compradores para os 2 últimos códigos: exatamente 2 Pix;
- 5 cliques simultâneos do mesmo usuário: 1 pedido e 1 código reservado;
- expiração devolve o código; cancelamento devolve o código; pagamento tardio é tratado;
- webhook repetido não duplica a entrega; código não é revelado antes do pagamento;
- cliente comum não acessa o admin; requisição vinda de outro site é bloqueada (CSRF).

---

## 2. Estrutura do projeto

```
tudonofree/
├─ public/                    # Site (servido pelo Cloudflare Pages)
│  ├─ index.html              # Loja / vitrine
│  ├─ entrar.html             # Login e cadastro (e-mail OU telefone)
│  ├─ curso.html              # Página do curso + checkout Pix + entrega do ID
│  ├─ minha-conta.html        # Área do aluno (IDs, PDFs, dados)
│  ├─ admin.html              # Painel admin
│  ├─ termos.html             # Modelo de termos/LGPD (REVISAR)
│  ├─ _headers                # Cabeçalhos de segurança
│  ├─ css/app.css             # Tema visual (gradiente das logos)
│  ├─ js/app.js               # Funções comuns do front-end
│  └─ assets/                 # Logo, ícone, favicon
├─ functions/
│  ├─ api/[[path]].js         # Todas as rotas da API
│  └─ _lib/                   # auth, estoque, appmax, pdf, email, util
├─ migrations/0001_init.sql   # Criação das tabelas
├─ scripts/
│  ├─ seed-id-unico.sql       # Curso "ID Único" + 15 códigos da sua planilha
│  └─ teste-fluxo.mjs         # Teste automatizado
├─ wrangler.toml              # Configuração do Cloudflare
└─ package.json
```

---

## 3. Publicação passo a passo

> Todos os comandos abaixo rodam no **PowerShell**, dentro da pasta do projeto, exceto quando outro local for indicado.

### 3.1 Pré-requisitos (uma vez)
- **Node.js 20 ou superior**: https://nodejs.org (versão LTS). Para conferir: `node -v`
- **Git**: https://git-scm.com. Para conferir: `git --version`
- Contas no **GitHub** e no **Cloudflare**.

Descompacte o projeto, por exemplo, em `C:\Projetos\tudonofree`, e instale as dependências:
```powershell
cd C:\Projetos\tudonofree
npm install            # baixa o wrangler (CLI do Cloudflare) e o pdf-lib
```

### 3.2 Levar o domínio tudonofree.com para o Cloudflare
O site fica no Cloudflare, então o **DNS** do domínio precisa estar lá. A hospedagem da HostGator não é usada.

1. Cloudflare → **Add a domain** → `tudonofree.com` → plano **Free**.
2. O Cloudflare importa os registros DNS atuais. **Confira se os registros MX (e-mail) estão lá** antes de continuar, se você usa e-mail @tudonofree.com na HostGator.
3. O Cloudflare mostra **2 nameservers** (ex.: `xxx.ns.cloudflare.com`).
4. No local onde o domínio foi **registrado** (HostGator ou Registro.br), troque os nameservers pelos 2 do Cloudflare.
5. Aguarde a ativação (de minutos a 24 h). O Cloudflare avisa por e-mail.

> Se o domínio for `.com` registrado na HostGator, a troca é feita no Portal do Cliente → Domínios → Gerenciar → Nameservers.

### 3.3 Criar o banco (D1) e o armazenamento de PDFs (R2)
```powershell
npx wrangler login                              # abre o navegador para autorizar sua conta Cloudflare
npx wrangler d1 create tudonofree-db            # cria o banco e mostra o "database_id"
```
Copie o `database_id` exibido e cole no `wrangler.toml`, no lugar de `00000000-0000-0000-0000-000000000000`.

```powershell
npx wrangler r2 bucket create tudonofree-arquivos              # bucket privado dos PDFs
npx wrangler d1 migrations apply tudonofree-db --remote        # cria as tabelas no banco real
```
Resultado esperado: a migração `0001_init.sql` aparece com ✅.

> No primeiro uso, o R2 pode pedir que você ative o serviço no painel (Cloudflare → R2). O plano gratuito cobre 10 GB.

### 3.4 Criar o repositório no GitHub e enviar o código
1. GitHub → **New repository** → nome `unitv` → *Create* (sem README).
2. No PowerShell:
```powershell
git init
git add .
git commit -m "Primeira versão da plataforma TudoNoFree"
git branch -M main
git remote add origin https://github.com/wladimirps/unitv.git
git push -u origin main
```
O `.gitignore` já impede o envio de `node_modules`, `.wrangler` e `.dev.vars` (segredos locais).

### 3.5 Conectar o GitHub ao Cloudflare Pages (deploy automático)
1. Cloudflare → **Workers & Pages** → **Create** → aba **Pages** → **Connect to Git**.
2. Autorize o GitHub e escolha o repositório `unitv`.
3. Configuração de build:
   - **Production branch:** `main`
   - **Framework preset:** None
   - **Build command:** `npm ci`
   - **Build output directory:** `public`
4. **Save and Deploy.** Em 1–2 minutos o site fica no ar em `unitv-cws.pages.dev`.

O banco (D1) e o R2 são ligados automaticamente pelo `wrangler.toml`.

**A partir daqui, todo `git push` na branch `main` publica o site sozinho.** Pushes em outras branches geram um link de pré-visualização, útil para testar mudanças sem afetar o site no ar.

### 3.6 Cadastrar os segredos (senhas de integração)
Cloudflare → Workers & Pages → `tudonofree` → **Settings** → **Variables and Secrets** → *Add* → tipo **Secret**:

| Nome | Valor |
|---|---|
| `APPMAX_CLIENT_ID` | client_id de **lojista** (merchant) da AppMax |
| `APPMAX_CLIENT_SECRET` | client_secret de lojista |
| `APPMAX_WEBHOOK_SECRET` | segredo do webhook (você define e cadastra o mesmo na AppMax) |
| `RESEND_API_KEY` | chave da API do Resend (opcional) |

Depois de salvar, faça um novo deploy (*Deployments → Retry deployment*) ou um `git push`.

As variáveis **não secretas** (`APPMAX_MODO`, `ADMIN_EMAILS`, `SITE_URL` etc.) ficam no `wrangler.toml`. Para alterá-las, edite o arquivo e faça `git push`.

### 3.7 Apontar o domínio
Pages → projeto `tudonofree` → **Custom domains** → *Set up a custom domain* → `tudonofree.com`. Repita para `www.tudonofree.com`. O Cloudflare cria o DNS e o certificado HTTPS automaticamente.

### 3.8 Configurar a AppMax
1. A API v1 da AppMax usa **OAuth2 com credenciais de lojista (merchant)**. Credenciais de *app* não criam pedidos (dão erro 401). Peça ao seu gerente ou ao suporte AppMax as credenciais de lojista para integração via API v1, de preferência com acesso ao **sandbox**.
2. Cadastre o webhook na AppMax:
   - URL: `https://unitv.tudonofree.com/api/webhooks/appmax`
   - Segredo: o mesmo valor de `APPMAX_WEBHOOK_SECRET`
   - Eventos: `order_paid`, `order_paid_by_pix`, `order_approved`, `order_pix_expired`, `order_refund`
3. **Teste no sandbox primeiro.** No `wrangler.toml`, troque `APPMAX_MODO = "sandbox"` e faça push. Compre com um CPF válido qualquer: o sandbox aprova em cerca de 5 s. Os CPFs `40827365144` e `40827365000109` ficam pendentes, o que serve para testar a expiração.
4. **Valide a unidade de valor:** compre um curso de R$ 49,90 e confira na AppMax se o pedido aparece como R$ 49,90. Se aparecer R$ 4.990,00 ou R$ 0,50, ajuste `APPMAX_VALOR_EM_CENTAVOS` (`"true"` = centavos, `"false"` = reais com casas decimais).
5. Com tudo validado, troque para `APPMAX_MODO = "producao"`, cadastre as credenciais de produção nos segredos e faça push.

> Mesmo que o webhook falhe, a tela do Pix consulta a AppMax a cada 10 s enquanto o cliente está com ela aberta. O painel admin também tem o botão **Reverificar** por pedido.

### 3.9 E-mail (Resend), opcional mas recomendado
1. Crie uma conta em https://resend.com → **Domains** → adicione `tudonofree.com`.
2. Crie no DNS do Cloudflare os registros que o Resend indicar (SPF/DKIM).
3. Gere a API key e cadastre em `RESEND_API_KEY`.
4. O e-mail sai de `EMAIL_FROM` (no `wrangler.toml`), com o ID e o PDF anexado. Acima de 7 MB, o e-mail leva só o link para a área do aluno.

Sem Resend, o aluno continua recebendo o ID **na tela** e em **Minha conta**, com download do PDF.

### 3.10 Primeiro acesso ao admin
1. Acesse `https://unitv.tudonofree.com/entrar.html#cadastro` e crie a conta com o e-mail listado em `ADMIN_EMAILS` (`wladimir.silva@granplast.com.br`). Ela vira admin automaticamente.
2. Entre em **Admin**:
   - **Cursos e preços:** crie o curso, defina o valor e envie o **PDF**;
   - **Estoque de IDs:** importe a planilha ou cole os IDs (um por linha);
   - **Pedidos:** acompanhe, reverifique na AppMax, reenvie e-mail e exporte CSV.

Para adicionar outro admin, inclua o e-mail em `ADMIN_EMAILS` (separado por vírgula) e faça push.

---

## 4. ⚠️ Códigos e Excel: atenção com a sua planilha

**Os 15 IDs da planilha `ID_unico.xlsx` terminam todos em 0.** O Excel guarda números com no máximo **15 dígitos significativos**. Ao digitar ou colar um número de 16 dígitos numa célula formatada como número, o 16º dígito vira 0 sem nenhum aviso. Isso é forte indício de que **os IDs da planilha foram corrompidos**.

Para corrigir:
1. Volte à origem dos IDs (sistema, fornecedor ou arquivo .txt/.csv original).
2. No Excel, selecione a coluna → **Formatar células → Texto** **antes** de colar. Outra opção é colar direto no campo de texto do painel admin.
3. O painel admin detecta e alerta quando a planilha tem IDs gravados como número grande ou todos terminando em 0. Ele também recusa valores em notação científica (`8,27E+15`).

O arquivo `scripts/seed-id-unico.sql` contém esses 15 IDs **apenas para teste local**. Não carregue esse arquivo em produção sem conferir os códigos.

---

## 5. Testar no seu computador (opcional)
```powershell
npm install
npm run db:local          # cria o banco local
npm run seed:local        # curso "ID Único" + 15 códigos de teste
npm run dev               # site em http://localhost:8788 (APPMAX_MODO=mock)
```
Em modo `mock`, nenhum Pix real é gerado. A tela do Pix mostra o botão **"Simular pagamento aprovado"**.

Teste automatizado, com `npm run dev` rodando em outro terminal:
```powershell
npm run teste
```

## 6. Atualizar o banco no futuro
Crie um arquivo novo em `migrations/` (ex.: `0002_cupom.sql`) e rode:
```powershell
npx wrangler d1 migrations apply tudonofree-db --remote
```
Faça isso **antes** do push do código que depende da mudança. Antes de alterações grandes, faça backup:
```powershell
npx wrangler d1 export tudonofree-db --remote --output=backup-AAAAMMDD.sql
```
O D1 também tem *Time Travel* (restauração para qualquer minuto dos últimos 30 dias) no painel do Cloudflare.

---

## 7. Segurança implementada
- Senhas com **PBKDF2-SHA256** (100 mil iterações + salt). O banco nunca guarda a senha.
- Sessão por cookie **HttpOnly + Secure + SameSite=Lax**. O banco guarda só o hash do token.
- Bloqueio após 8 tentativas de login erradas em 15 min (por identificador + IP).
- Proteção CSRF (checagem de `Origin`) e cabeçalhos de segurança (`_headers`: CSP, HSTS, X-Frame-Options).
- Webhook com **assinatura HMAC-SHA256** e confirmação obrigatória na API da AppMax.
- PDF guardado em bucket **privado**, liberado só ao comprador logado, com capa personalizada (ID + nome) e rodapé "Licenciado para…" em todas as páginas.
- Log de auditoria das ações do admin (tabela `audit_log`).
- O CPF é guardado porque a AppMax exige o documento no Pix e aparece mascarado na tela.

## 8. Pendências e recomendações
| # | Item | Prioridade |
|---|---|---|
| 1 | Conferir os IDs da planilha (16º dígito perdido pelo Excel) | **Alta** |
| 2 | Obter credenciais de **lojista** da API v1 AppMax e validar no sandbox (inclusive centavos x reais) | **Alta** |
| 3 | Implementar **"Esqueci minha senha"** (por e-mail via Resend; por SMS/WhatsApp exige outro provedor) | **Alta** |
| 4 | Revisar `termos.html` (CDC art. 49 – arrependimento, LGPD) com jurídico/contador | Média |
| 5 | Definir a marca: o site usa o nome **TudoNoFree** com a logo **MeuSmartApp**. Para trocar, substitua `public/assets/logo-web.jpg` e `icone.png` | Média |
| 6 | Política para estorno/chargeback **após** a entrega: o ID já foi revelado. Hoje o pedido só fica marcado como "estornado" | Média |
| 7 | Ativar **Cloudflare Turnstile** (captcha gratuito) no cadastro, se aparecerem cadastros automatizados | Baixa |
| 8 | A biblioteca de leitura de planilha (`vendor-xlsx.min.js`, SheetJS 0.18.5) tem alertas de segurança conhecidos. O risco é baixo porque só o admin a usa, com arquivos próprios | Baixa |

## 9. Histórico de alterações
| Data | Alteração | Responsável |
|---|---|---|
| 11/12/2026 | Versão inicial: loja, login e-mail/telefone, Pix AppMax, estoque atômico de IDs, PDF personalizado, painel admin | TI |
