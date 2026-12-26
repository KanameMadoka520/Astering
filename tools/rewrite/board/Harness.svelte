<script>
	import Board from './Board.svelte'
	const { lang, userId, project, view, buckets } = window.seed
	let lanes = $state.raw(buckets)
	let active = $state(null)
	const calls = (window.calls = [])
	let fail = $state(false)
	window.fail = () => (fail = true)
	let next = 200000
	async function write(name, ...args) {
		calls.push([name, ...args])
		await new Promise((resolve) => setTimeout(resolve, 30))
		if (fail) {
			fail = false
			throw { status: 409 }
		}
	}
	const update = (fn) =>
		(lanes = lanes.map((lane) => {
			const tasks = fn(lane)
			return { ...lane, tasks, count: tasks.length }
		}))
	const oncreate = async (id, title) => {
		await write('create', id, title)
		const record = { id: next++, project_id: project.id, title, bucket_id: id }
		update((lane) => (lane.id === id ? [record, ...lane.tasks] : lane.tasks))
		return record
	}
	const onmove = async (task, id, before) => {
		await write('move', task.id, id, before)
		update((lane) => {
			const tasks = lane.tasks.filter((t) => t.id !== task.id)
			if (lane.id === id)
				tasks.splice(before ? tasks.findIndex((t) => t.id === before) : tasks.length, 0, {
					...task,
					bucket_id: id,
				})
			return tasks
		})
	}
	const onupdate = async (task, patch) => {
		await write('update', task.id, patch)
		const record = { ...task, ...patch }
		update((lane) => lane.tasks.map((t) => (t.id === task.id ? record : t)))
		return record
	}
	const oncreatebucket = async (title) => {
		await write('createbucket', title)
		const lane = { id: ++next, title, count: 0, tasks: [] }
		lanes = [...lanes, lane]
		return lane
	}
	const onupdatebucket = async (lane, patch) => {
		await write('updatebucket', lane.id, patch)
		const record = { ...lane, ...patch }
		lanes = lanes.map((item) => (item.id === lane.id ? record : item))
		return record
	}
</script>

<Board
	{lang}
	{userId}
	{project}
	{view}
	buckets={lanes}
	{oncreate}
	{onupdate}
	{onmove}
	{oncreatebucket}
	{onupdatebucket}
	selection={active}
	onselect={(id) => (active = id)}
	timezone="Asia/Shanghai"
/>
