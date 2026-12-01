// Declares the `/couchwarp` slash commands for the Discord application, once, and again
// whenever they change. The bot token never goes in the repository:
//
//   DISCORD_APPLICATION_ID=… DISCORD_BOT_TOKEN=… node tools/discord/register.mjs
//
// The commands work in servers and in private messages, installed on a server or on an
// account (Discord's "user install"). Answers come from the site's
// /api/discord/interactions, set as the Interactions Endpoint URL of the application.

const application = process.env.DISCORD_APPLICATION_ID
const token = process.env.DISCORD_BOT_TOKEN
if (!application || !token) {
  console.error('Set DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN.')
  process.exit(2)
}

const SUB_COMMAND = 1
const STRING = 3
const GUILD_INSTALL = 0
const USER_INSTALL = 1
const GUILD = 0
const BOT_DM = 1
const PRIVATE_CHANNEL = 2

const commands = [
  {
    name: 'couchwarp',
    description: 'Couchwarp games: public ones, or one by its code',
    description_localizations: { fr: 'Parties Couchwarp : les publiques, ou une par son code' },
    integration_types: [GUILD_INSTALL, USER_INSTALL],
    contexts: [GUILD, BOT_DM, PRIVATE_CHANNEL],
    options: [
      {
        type: SUB_COMMAND,
        name: 'parties',
        description: 'The public games open now',
        description_localizations: { fr: 'Les parties publiques ouvertes' },
      },
      {
        type: SUB_COMMAND,
        name: 'partie',
        description: 'Show a game and a button to join it',
        description_localizations: { fr: 'Montrer une partie et un bouton pour la rejoindre' },
        options: [
          {
            type: STRING,
            name: 'code',
            description: 'The six-character game code',
            description_localizations: { fr: 'Le code de la partie, six caractères' },
            required: true,
            min_length: 6,
            max_length: 8,
          },
        ],
      },
    ],
  },
]

const response = await fetch(`https://discord.com/api/v10/applications/${application}/commands`, {
  method: 'PUT',
  headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(commands),
})
if (!response.ok) {
  console.error(`Discord answered ${response.status}: ${await response.text()}`)
  process.exit(1)
}
console.log('Commands declared:', (await response.json()).map((command) => command.name).join(', '))
