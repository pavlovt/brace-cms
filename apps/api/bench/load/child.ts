// The process that `runLoad()` starts.
import { generate, type LoadOptions } from './generator.js'

process.once('message', async (options: LoadOptions) => {
  const answer = await generate(options).then(
    (result) => ({ result }),
    (error: unknown) => ({ error: String(error) }),
  )
  process.send?.(answer, () => process.disconnect?.())
})
