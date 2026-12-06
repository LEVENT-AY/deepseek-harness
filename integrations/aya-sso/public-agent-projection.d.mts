/** Type boundary for the runtime-validated plain ESM private integration.
 * Untrusted arguments are validated by the implementation. The native stream
 * and tool continuation retain the upstream result types.
 */
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
type Run = { scope: { sessionId: string }; profile: { provider: string; model: string; maxOutputTokens: number; tools: readonly unknown[] }; signal: AbortSignal; maxToolCalls: number }
type ProjectedRequest = { provider: string; model: string; maxTokens: number; messages: readonly unknown[] }
type IsAgentLoopRequest = (options: GenerateOptions) => boolean
type Dispatch<R> = (run: R, body: ProjectedRequest, signal: AbortSignal) => AsyncIterable<StreamChunk>
type ToolGate = { publish(run: unknown, options: unknown, calls: unknown): void; guard(exec: unknown): string | undefined; execute<T>(exec: unknown, next: () => T): Promise<Awaited<T>>; close(): void }
export function projectTrustedNativeAgentRequest(options: GenerateOptions, run: Run, isAgentLoopRequest: IsAgentLoopRequest): ProjectedRequest
export function createNativeToolGate<R extends Run>(input: {run:R;agent:unknown;definitions:readonly unknown[];authorize:(run:R,signal:AbortSignal)=>boolean|Promise<boolean>}): ToolGate
export function createTrustedNativeAgentStream<R extends Run>(input: {isAgentLoopRequest:IsAgentLoopRequest;resolveRun:(sessionId:string,signal:AbortSignal)=>R|Promise<R>;dispatch:Dispatch<R>;toolGate?:ToolGate}): (options:GenerateOptions)=>AsyncGenerator<StreamChunk>
export function createNativeAgentRunRouter(input:{isAgentLoopRequest:IsAgentLoopRequest;maxRuns?:number}):{
 register<R extends Run>(input:{run:R;agent:unknown;definitions:readonly unknown[];authorize:(run:R,signal:AbortSignal)=>boolean|Promise<boolean>;dispatch:Dispatch<R>}):{close():Promise<void>}
 stream(options:GenerateOptions):AsyncGenerator<StreamChunk>
 guard(exec:unknown):string|undefined
 execute<T>(exec:unknown,next:()=>T):Promise<Awaited<T>>
}
