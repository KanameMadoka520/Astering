import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createClient } from '@hey-api/openapi-ts'

const input = process.env.ASTERING_OPENAPI_INPUT || process.env.VIKUNJA_OPENAPI_INPUT
if (!input) {
	throw new Error('ASTERING_OPENAPI_INPUT must point to a local OpenAPI JSON file')
}
const native = JSON.parse(readFileSync(input, 'utf8'))
let specification = native
if (process.env.ASTERING_SDK_KEEP_V81 === '1') {
	specification = JSON.parse(readFileSync(new URL('../server/contracts/sdk-v81.json', import.meta.url), 'utf8'))
	// Keep the checked-in client's compatibility shapes and append new paths
	// from the Rust catalog. Full native schema checks use the default mode.
	for (const [path, methods] of Object.entries(native.paths)) {
		specification.paths[path] ??= methods
	}
	const schemas = specification.components.schemas
	const nativeSchemas = native.components.schemas
	specification.paths['/drive/files'].get.parameters = native.paths['/drive/files'].get.parameters
	specification.paths['/drive/files'].post.parameters = native.paths['/drive/files'].post.parameters
	for (const shape of [
		'DriveFile', 'DriveChange', 'DriveUsage', 'DriveListBodyBody', 'DriveLegacyChatPage',
		'ProjectFile', 'ProjectFilePage', 'ProjectFileReuse',
	]) {
		schemas[shape] = nativeSchemas[shape]
	}
	const preview = native.paths['/ai/prompt'].get.parameters.find((p) => p.name === 'wellness')
	if (preview) specification.paths['/ai/prompt'].get.parameters.push(preview)
	for (const [name, definition] of Object.entries(nativeSchemas)) {
		if (name.startsWith('Wellness') || (name.startsWith('Note') && !schemas[name])) schemas[name] = definition
	}
	for (const [schema, properties] of [
		['Connection', ['fallback_keys']],
		['RunInput', ['read_text_attachment_ids']],
		['ToolModules', ['wellness']],
		['NavigationIntent', ['page', 'current_project', 'file_type']],
		['VoiceCommand', ['surface']],
		['CompassEntryBody', ['audience', 'can_manage_audience', 'restricted', 'created_by', 'updated_by', 'actions', 'source', 'restored_from_revision', 'created_source']],
		['CompassRevision', ['updated_by', 'actions', 'source', 'restored_from_revision']],
		['AsterNote', ['owner', 'last_editor', 'role', 'shared', 'member_count', 'collab_version']],
		['AsterNoteSegment', ['author']],
	]) {
		for (const name of properties) {
			const definition = nativeSchemas[schema].properties[name]
			if (definition) schemas[schema].properties[name] = definition
		}
	}
	const scope = native.paths['/notes'].get.parameters.find((p) => p.name === 'scope')
	if (scope) specification.paths['/notes'].get.parameters.push(scope)
	const segments = native.paths['/notes/{id}'].delete.parameters.find((p) => p.name === 'expected_segments')
	if (segments) specification.paths['/notes/{id}'].delete.parameters.push(segments)
	for (const name of ['CompassContributor', 'CompassRevisionAction', 'CompassRevisionSource', 'CompassAudience', 'CompassAudienceOption', 'PaginatedCompassAudienceOption']) {
		if (nativeSchemas[name]) schemas[name] = nativeSchemas[name]
	}
	const path = '/compass/entries/{entry}'
	for (const media of ['application/merge-patch+json', 'application/merge-patch+shorthand']) {
		const patch = native.paths[path].patch.requestBody.content[media].schema.properties
		if (patch.audience) {
			specification.paths[path].patch.requestBody.content[media].schema.properties.audience = patch.audience
		}
	}
}

await createClient({
	input: specification,
	output: {
		path: process.env.ASTERING_SDK_OUTPUT || fileURLToPath(new URL('./generated', import.meta.url)),
		module: { extension: '.js' },
	},
	plugins: [
		'@hey-api/typescript',
		'@hey-api/sdk',
		{
			name: '@hey-api/client-fetch',
			throwOnError: true,
		},
	],
})
