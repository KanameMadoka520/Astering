// The client only accepts the server's canonical, lowercase UUID form.
// Callers still have to fetch the resource under the signed-in account.
export const isConversationId = (id: unknown): id is string =>
	typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
