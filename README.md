# TelegramWhatsAppMonitor

Aplicativo local em JavaScript para monitorar mensagens recebidas no Telegram e encaminhar correspondências para um número de WhatsApp.

## Requisitos

- Windows 10/11
- Node.js 24 (Node.js 24.22.1 recomendado)
- Conta do Telegram
- WhatsApp no celular
- Credenciais Telegram API ID e API Hash em https://my.telegram.org

## Instalação

1. Extraia o projeto para uma pasta permanente, por exemplo `C:\Users\SEU_USUARIO\Desktop\coding\TelegramWhatsAppMonitor`.
2. Abra o PowerShell nessa pasta.
3. Execute:

```powershell
npm install
Copy-Item .env.example .env
notepad .env
```

4. Preencha `TELEGRAM_API_ID` e `TELEGRAM_API_HASH` no `.env`.
5. Inicie:

```powershell
npm start
```

6. Abra `http://localhost:3000`.

## Primeira configuração

1. No dashboard, configure a palavra-chave e o WhatsApp de destino em formato internacional, apenas números (ex.: `5585999999999`).
2. Conecte o Telegram: informe o número com código do país, solicite o código e confirme. Se a conta usar verificação em duas etapas, informe a senha quando solicitada.
3. Conecte o WhatsApp escaneando o QR Code exibido no painel em **Dispositivos conectados**.
4. Mantenha o processo Node em execução. O dashboard pode ser fechado; o servidor continua monitorando.

## Inicialização com Windows

Depois de testar que tudo funciona, abra PowerShell na pasta do projeto e execute:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\install-startup.ps1
```

Isso configura a inicialização automática para o usuário atual e cria o atalho `TelegramWhatsAppMonitor` na Área de Trabalho. Use esse atalho para iniciar o controlador sem deixar um terminal aberto. Ao iniciar, o aplicativo mostra um ícone na bandeja do sistema. Clique com o botão direito no ícone para abrir o painel, iniciar ou parar o monitor, ou encerrar o aplicativo; um duplo clique abre o painel. Execute o mesmo comando novamente para recriar os atalhos. Para desativar a inicialização automática, apague `TelegramWhatsAppMonitor.lnk` da pasta de Inicialização do Windows; o atalho da Área de Trabalho continuará funcionando.

## Segurança

- Nunca compartilhe `.env`, `data/telegram.session` ou `data/whatsapp-session`.
- Não envie esses arquivos ao GitHub.
- O servidor escuta apenas em `127.0.0.1`; não exponha a porta à internet.
- A sessão do Telegram e a sessão do WhatsApp dão acesso às respectivas contas.
- `whatsapp-web.js` é uma biblioteca não oficial que automatiza o WhatsApp Web. O uso pode ser instável e está sujeito às regras e limitações do WhatsApp.
- As mensagens de grupos privados podem não ter um link público. Nesses casos, o alerta ainda inclui o texto e o nome do grupo.

## Observações da versão inicial

- A busca é textual, sem IA ou interpretação de preço; ignora maiúsculas, acentos e espaços dentro do termo.
- O alerta é criado apenas para mensagens novas recebidas depois que o monitoramento começa.
- Alertas aguardam o WhatsApp ficar conectado; o painel mostra se o envio foi concluído ou falhou.
- O painel exibe os eventos recentes de diagnóstico; o histórico completo fica em `data/monitor.log`.
- Os logs registram estados e erros técnicos, sem incluir o texto das mensagens monitoradas.
- O botão **Enviar teste ao WhatsApp salvo** verifica o envio sem depender do Telegram.
- O painel mostra os números das contas conectadas e separa a lista ativa de palavras-chave do editor e do número de destino do WhatsApp.
- Ao iniciar o monitor, os 500 diálogos mais recentes são carregados para resolver entidades de canais e grupos.
- Os canais configurados em `data/telegram-chats.json` também são consultados a cada 10 segundos como fallback para atualizações que o Telegram não enviar em tempo real.
- O arquivo JSON impede alertas duplicados para a mesma mensagem.
- A conta do Telegram precisa continuar conectada e ter acesso às conversas monitoradas.


## Compatibilidade com Node.js 24

Esta versão usa o módulo SQLite integrado `node:sqlite` do Node.js 24.
Não instala `better-sqlite3` e não exige Visual Studio C++ Build Tools para o banco de dados.
O Node.js pode exibir um aviso de experimentalidade do módulo SQLite, dependendo da versão.
