/** Private built Node-runtime child entry; source execution calls runNodeMain directly. */
import { exitWhenParentExits, openInheritedControlChannel } from '@deepseek-ai/dsh-subprocess/control'
import { runNodeMain } from './process.ts'

exitWhenParentExits()
void runNodeMain(openInheritedControlChannel(), Number(process.argv[2]), process)
