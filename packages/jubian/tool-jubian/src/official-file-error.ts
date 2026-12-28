/** Fixed recovery diagnostics safe for the official account guard and Session log. */
import { HarnessError } from '@deepseek-ai/dsh-llm'

const failures = {
  ABORTED: 'Jubian file recovery was cancelled. Check the workspace before continuing.',
  JUBIAN_MCP_FILE_RECEIPT: 'No unique completed video matches this project, storyboard and task. Check the official history.',
  JUBIAN_MCP_FILE_TRANSFER: 'The official video transfer could not be confirmed. Check the media origin and task receipt.',
  JUBIAN_MCP_FILE_VIDEO: 'The official file failed video checks. Inspect the existing result before using it.',
  JUBIAN_MCP_FILE_WORKSPACE: 'Could not verify the saved video. Check the workspace folder, file and permissions.',
  JUBIAN_MCP_FILE_RETAINED: 'A temporary video may remain. Check the local decoder and workspace before cleanup.',
}

/** Never attach a signed URL, an external failure or a caller-provided abort reason. */
export class OfficialFileError extends HarnessError {
  constructor(code: keyof typeof failures) {
    super(failures[code], code)
    this.name = code === 'ABORTED' ? 'AbortError' : 'OfficialFileError'
  }
}
