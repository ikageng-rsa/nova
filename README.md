# Nova

## Requirements

- Windows 10/11 (the service scripts are PowerShell)
- Node.js 20 or later
- Docker Desktop, for n8n
- A Google account for Nova (Calendar, Gmail, Drive)
- An Anthropic API key

## 1. The bot

```powershell
git clone https://github.com/ikageng-rsa/nova.git
```

```powershell
cd nova
```

```powershell
npm install
```

```powershell
npx playwright install chromium
```

```powershell
Copy-Item .env.example .env
```

Generate one token and use it for both `SERVICE_TOKEN` and `N8N_WEBHOOK_TOKEN`:

```powershell
[Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 }))
```

Then set these in `.env` (every other setting is described in `.env.example`):

| Setting | Value |
| --- | --- |
| `SERVICE_HOST` | `0.0.0.0`, so n8n in Docker can reach the bot |
| `SERVICE_TOKEN` | the token |
| `N8N_WEBHOOK_TOKEN` | the same token |
| `N8N_WEBHOOK_URL` | `http://localhost:5678/webhook/nova-ask` |
| `N8N_SESSION_ENDED_URL` | `http://localhost:5678/webhook/nova-session-ended` |

Check it:

```powershell
npm run typecheck
```

```powershell
npm test
```

## 2. n8n

```powershell
docker run -d --name n8n --restart unless-stopped -p 5678:5678 -v "$env:USERPROFILE\n8n-data:/home/node/.n8n" -e GENERIC_TIMEZONE=Africa/Johannesburg docker.n8n.io/n8nio/n8n:latest
```

Open http://localhost:5678 and create the owner account.

### Credentials

| Name | Type | Notes |
| --- | --- | --- |
| `Google Calendar account` | Google Calendar OAuth2 | Nova's Google account |
| `Gmail account` | Gmail OAuth2 | Nova's Google account |
| `Google Drive account` | Google Drive OAuth2 | Nova's Google account |
| `Header Auth account` | Header Auth | Name `X-Bot-Token`, value the token from `.env` |

In Nova's Google Calendar, set **Settings > Event settings > Add invitations to my calendar** to **From everyone**, or invites from new senders never reach the calendar.

### Data tables

**Clients**

| Column | Type |
| --- | --- |
| `name` | string |
| `domain` | string |
| `notes` | string |

**Meetings**

| Column | Type |
| --- | --- |
| `event` | string |
| `client` | string |
| `date` | date |
| `subject` | string |
| `status` | string |
| `documentType` | string |
| `documentSessionkey` | string |
| `latestVersion` | string |
| `driveFile` | string |
| `summary` | string |

### Workflows

Import every file in `n8n/` (**Workflows > Import from file**), in this order:

1. `get-document-playbook.workflow.json`
2. `get-client-history.workflow.json`
3. `execute-join-meeting-bot.workflow.json`
4. `handle-new-invite.workflow.json`
5. `check-new-invites.workflow.json`
6. `check-meetings-coming-up.workflow.json`
7. `nudge-agent-trigger.workflow.json`
8. `nova-session-ended.workflow.json`

In each one, reselect the credentials and data tables on any node that shows a warning. Then point these nodes at the workflows you imported:

| Workflow | Node | Calls |
| --- | --- | --- |
| Check meetings coming up | Start a join run per meeting | Execute join meeting bot |
| Handle new invite | Start the join run | Execute join meeting bot |
| Check new invites | Handle each invite | Handle new invite |

### The agent

Under **Agents**, create an agent named `Nova agent`:

- **Model:** Claude (Anthropic credential with your API key)
- **Instructions:** the contents of `agent/nova-instructions.md`
- **Tools:**
  - **Get document playbook** workflow: "Returns the playbook for a document type (proposal or brs)."
  - **Get client history** workflow: "Returns the client and its earlier meetings for a calendar event id."

In **Nudge agent trigger** and **Nova session ended**, select `Nova agent` on the **Message an Agent** node.

Publish all the workflows.

## 3. Run

Join one meeting (set `MEETING_URL` in `.env`):

```powershell
npm start
```

Or run the join service that n8n calls:

```powershell
npm run serve
```

To start the service at log on, without a window:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\register-serve-task.ps1
```

Stop or start it:

```powershell
Stop-ScheduledTask -TaskName 'Nova join service'
```

```powershell
Start-ScheduledTask -TaskName 'Nova join service'
```

Remove it:

```powershell
Unregister-ScheduledTask -TaskName 'Nova join service' -Confirm:$false
```

The service logs to `debug/serve.log`.

## Tools

| Command | What it does |
| --- | --- |
| `npm run join -- "<meeting link>"` | Asks the running service to join a meeting |
| `npx tsx scripts/check-agent.ts "<question>"` | Sends one question to the agent without a meeting |
| `npx tsx scripts/simulate-meeting.ts --dry` | Shows where a scripted meeting would call Nova |
| `npx tsx scripts/render-sample.ts` | Renders a sample document to `output/` |
