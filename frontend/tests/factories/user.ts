import {faker} from '@faker-js/faker'

import {Factory} from '../support/factory'
import {TEST_PASSWORD_HASH} from '../support/constants'

export interface UserAttributes {
	id: number | '{increment}';
	username: string;
	password?: string;
	status: number;
	issuer: string;
	language: string;
	created: string;
	updated: string;
}

export class UserFactory extends Factory {
	static table = 'users'

	// Verify that increment markers and callbacks resolved before testing
	// permissions with multiple signed-in accounts.
	static async create(count = 1, override: Record<string, unknown> = {}, truncate = true) {
		const rows = await super.create(count, override, truncate)
		const hasIdentity = (row: Record<string, unknown>): row is Record<string, unknown> & {id: number, username: string} =>
			typeof row.id === 'number' && typeof row.username === 'string'
		if (!rows.every(hasIdentity)) throw new Error('Invalid user fixture identity')
		return rows
	}

	static factory() {
		const now = new Date()

		return {
			id: '{increment}',
			username: faker.string.alphanumeric(10) + faker.string.uuid(),
			password: TEST_PASSWORD_HASH,
			status: 0,
			issuer: 'local',
			language: 'en',
			created: now.toISOString(),
			updated: now.toISOString(),
		}
	}
}
