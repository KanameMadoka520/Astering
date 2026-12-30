import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createClient } from '@hey-api/openapi-ts'

const input = process.env.ASTERING_OPENAPI_INPUT || process.env.VIKUNJA_OPENAPI_INPUT
if (!input) {
	throw new Error('ASTERING_OPENAPI_INPUT must point to a local OpenAPI JSON file')
}

await createClient({
	input: JSON.parse(readFileSync(input, 'utf8')),
	output: process.env.ASTERING_SDK_OUTPUT || fileURLToPath(new URL('./generated', import.meta.url)),
	plugins: [
		'@hey-api/typescript',
		'@hey-api/sdk',
		{
			name: '@hey-api/client-fetch',
			throwOnError: true,
		},
	],
})
