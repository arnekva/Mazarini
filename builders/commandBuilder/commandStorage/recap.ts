import { ISlashCommandItem } from '../commandBuilder'

/** Saved version of the recap command */
export const recapCommand: ISlashCommandItem = {
    commandName: 'recap',
    commandDescription: 'Få en oversikt over ting du har gått glipp av',
    subCommands: [
        {
            commandName: 'loot',
            commandDescription: 'Vis rewards du ikke har claimet eller åpnet ennå',
        },
    ],
}
