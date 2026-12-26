const lightbox = document.querySelector('dialog')
const stage = lightbox.querySelector('.stage')
const photo = stage.querySelector('img')
const readout = lightbox.querySelector('output')
const zoom = lightbox.querySelector('.zoom')
const plates = Array.from(document.querySelectorAll('.plate'))
let active = 0

function resize(original) {
	stage.classList.toggle('original', original)
	zoom.setAttribute('aria-pressed', String(original))
	zoom.textContent = original ? '适应窗口' : '原尺寸'
	stage.scrollTo(0, 0)
}
function show(index) {
	active = (index + plates.length) % plates.length
	const image = plates[active].querySelector('img')
	photo.alt = image.alt
	photo.src = image.src
	readout.textContent = active + 1 + ' / ' + plates.length + '　' + photo.alt
	resize(false)
	if (!lightbox.open) {
		lightbox.showModal()
		lightbox.querySelector('.close').focus({ preventScroll: true })
	}
}
plates.forEach((plate, index) => plate.addEventListener('click', () => show(index)))
zoom.addEventListener('click', () => resize(!stage.classList.contains('original')))
lightbox.querySelector('.close').addEventListener('click', () => lightbox.close())
lightbox.querySelector('.prev').addEventListener('click', () => show(active - 1))
lightbox.querySelector('.next').addEventListener('click', () => show(active + 1))
lightbox.addEventListener('close', () => {
	photo.removeAttribute('src')
	plates[active].focus({ preventScroll: true })
	if (
		plates[active].getBoundingClientRect().top < 0 ||
		plates[active].getBoundingClientRect().bottom > innerHeight
	)
		plates[active].scrollIntoView({ block: 'center' })
})
lightbox.addEventListener('keydown', (event) => {
	if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
	if (event.target === stage && stage.classList.contains('original')) return
	if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
		event.preventDefault()
		show(active + (event.key === 'ArrowLeft' ? -1 : 1))
	}
})
const nav = document.querySelector('nav > div')
const parts = [...document.querySelectorAll('main section')]
const anchors = [...nav.querySelectorAll('a')]
let previous,
	scheduled = false
function indicateChapter() {
	scheduled = false
	const top = nav.getBoundingClientRect().bottom + 14
	const chapter = parts.findIndex((section) => section.getBoundingClientRect().bottom > top)
	if (chapter === previous) return
	anchors[previous]?.removeAttribute('aria-current')
	previous = chapter
	const current = anchors[chapter]
	if (!current) return
	current.setAttribute('aria-current', 'location')
	const bounds = current.getBoundingClientRect()
	const box = nav.getBoundingClientRect()
	if (bounds.right > box.right || bounds.left < box.left)
		nav.scrollLeft += bounds.left - box.left + (bounds.width - box.width) / 2
}
function queueCheck() {
	if (scheduled) return
	scheduled = true
	requestAnimationFrame(indicateChapter)
}
addEventListener('scroll', queueCheck, { passive: true })
addEventListener('resize', queueCheck)
queueCheck()
