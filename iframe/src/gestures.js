export const gestureDirections = { up: '上', right: '右', down: '下', left: '左' };
export const defaultGestures = { up: 'line', right: 'dim', down: 'trim', left: 'select' };

const radius = 72;
const center = 76;
const deadZone = 23;
const holdDelay = 200;
const dragThreshold = 8;
const directions = Object.keys(gestureDirections);
function position(angle, r) {
	const radians = angle * Math.PI / 180;
	return [center + r * Math.cos(radians), center + r * Math.sin(radians)];
}

function sector(angle) {
	const start = angle - 43;
	const end = angle + 43;
	return `M${position(start, radius)} A${radius},${radius} 0 0 1 ${position(end, radius)}
		L${position(end, deadZone)} A${deadZone},${deadZone} 0 0 0 ${position(start, deadZone)} Z`;
}

function directionAt(dx, dy, distance) {
	if (distance < deadZone)
		return null;
	if (Math.abs(dx) > Math.abs(dy))
		return dx > 0 ? 'right' : 'left';
	return dy > 0 ? 'down' : 'up';
}

export function bindMouseGestures(canvas, api) {
	const wheel = document.createElement('div');
	wheel.id = 'gestureWheel';
	wheel.hidden = true;
	wheel.setAttribute('aria-hidden', 'true');
	document.getElementById('app').append(wheel);
	let current = null;

	function reveal() {
		const { x, y } = current;
		wheel.style.left = `${Math.max(center, Math.min(x, innerWidth - center))}px`;
		wheel.style.top = `${Math.max(center, Math.min(y, innerHeight - center))}px`;
		wheel.classList.toggle('label-above', y > innerHeight - center - 26);
		const mapping = api.mapping();
		wheel.innerHTML = `<svg viewBox="0 0 ${center * 2} ${center * 2}">${directions.map((direction, index) => {
			const angle = 90 * (index - 1);
			const [ix, iy] = position(angle, 47);
			const id = mapping[direction];
			return `<g data-gesture-direction="${direction}"><path d="${sector(angle)}"/><title>${api.name(id)}</title>
				<svg class="ico" x="${ix - 12}" y="${iy - 12}" width="24" height="24" viewBox="0 0 24 24"><use href="#i-${id}"/></svg></g>`;
		}).join('')}<circle cx="${center}" cy="${center}" r="3"/></svg><span class="gesture-label" hidden></span>`;
		wheel.hidden = false;
	}

	function track(e) {
		const dx = e.clientX - current.x;
		const dy = e.clientY - current.y;
		const distance = Math.hypot(dx, dy);
		if (wheel.hidden && distance >= dragThreshold) {
			clearTimeout(current.timer);
			reveal();
		}
		if (!wheel.hidden) {
			const direction = directionAt(dx, dy, distance);
			if (direction !== current.direction) {
				current.direction = direction;
				wheel.querySelector('.active')?.classList.remove('active');
				const label = wheel.querySelector('.gesture-label');
				label.hidden = !direction;
				if (direction) {
					wheel.querySelector(`[data-gesture-direction="${direction}"]`).classList.add('active');
					label.textContent = api.name(api.mapping()[direction]);
				}
			}
		}
	}

	function cancel() {
		if (!current)
			return false;
		const { pointer, timer } = current;
		current = null;
		clearTimeout(timer);
		wheel.hidden = true;
		if (canvas.hasPointerCapture(pointer))
			canvas.releasePointerCapture(pointer);
		return true;
	}

	canvas.addEventListener('contextmenu', e => e.preventDefault());
	canvas.addEventListener('pointerdown', (e) => {
		if (e.button !== 2 || current || !api.canStart())
			return;
		e.preventDefault();
		const enabled = api.enabled();
		current = {
			pointer: e.pointerId,
			x: e.clientX,
			y: e.clientY,
			target: api.target(e),
			enabled,
			timer: enabled ? setTimeout(reveal, holdDelay) : null,
			direction: null,
		};
		canvas.setPointerCapture(e.pointerId);
	});
	canvas.addEventListener('pointermove', (e) => {
		if (current?.pointer === e.pointerId && current.enabled && (e.buttons & 2))
			track(e);
	});
	canvas.addEventListener('pointerup', (e) => {
		if (current?.pointer !== e.pointerId || e.button !== 2)
			return;
		if (current.enabled)
			track(e);
		const { direction, target } = current;
		const tapped = wheel.hidden;
		cancel();
		if (direction)
			api.command(api.mapping()[direction]);
		else if (tapped)
			api.tap(e, target);
	});
	for (const event of ['pointercancel', 'lostpointercapture']) {
		canvas.addEventListener(event, (e) => {
			if (current?.pointer === e.pointerId)
				cancel();
		});
	}
	window.addEventListener('blur', cancel);
	return { cancel };
}
