// Camera popup for Ceres Assistant.
// Application-specific photo handling belongs in the opener, not in this file.
// Integration: open camera.html from the same origin and define
// window.onCameraPhoto({ dataUrl, mimeType }) in the opening application.
// Resolve after saving the photo; reject to display an error and keep the camera open.
const cameraPreview = document.getElementById('camera-preview');
const takePhotoButton = document.getElementById('take-photo-button');
const cameraStatus = document.getElementById('camera-status');
const switchCameraButton = document.getElementById('switch-camera-button');
let cameraStream = null;
let cameras = [];
let activeCameraId = '';

window.addEventListener('pagehide', () => {
	if (cameraStream) cameraStream.getTracks().forEach(track => track.stop());
});

async function startCamera(deviceId = null) {
	takePhotoButton.disabled = true;
	switchCameraButton.disabled = true;
	cameraStatus.textContent = 'Opening camera…';
	try {
		const openingPage = window.opener;
		const lastCameraId = openingPage?.lastCameraWindowDeviceId;
		let video = true;
		if (deviceId !== null) {
			video = { deviceId: { exact: deviceId } };
		} else if (lastCameraId) {
			video = { deviceId: { ideal: lastCameraId } };
		}
		if (cameraStream) cameraStream.getTracks().forEach(track => track.stop());
		cameraPreview.srcObject = null;
		if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access is unavailable in this browser or connection.');
		cameraStream = await navigator.mediaDevices.getUserMedia({
			video,
			audio: false
		});
		cameraPreview.srcObject = cameraStream;
		await cameraPreview.play();
		const track = cameraStream.getVideoTracks()[0];
		cameraPreview.classList.toggle('mirrored', track.getSettings().facingMode === 'user');
		activeCameraId = track.getSettings().deviceId;
		cameras = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === 'videoinput');
		if (openingPage && !openingPage.closed) openingPage.lastCameraWindowDeviceId = activeCameraId;
		cameraStatus.textContent = '';
		takePhotoButton.disabled = false;
	} catch (error) {
		if (error.name === 'NotFoundError') {
			cameraStatus.textContent = 'No camera found.';
		} else if (error.name === 'NotAllowedError') {
			cameraStatus.textContent = 'Camera access denied. Allow camera access in your browser.';
		} else if (error.name === 'NotReadableError') {
			cameraStatus.textContent = 'Camera unavailable. It may be in use by another application.';
		} else {
			cameraStatus.textContent = `Could not open camera: ${error.message}`;
		}
		console.error(`[Camera] Open failed: ${error.name}: ${error.message}`);
	} finally {
		switchCameraButton.disabled = cameras.length < 2;
	}
}

switchCameraButton.addEventListener('click', () => {
	const currentIndex = cameras.findIndex(device => device.deviceId === activeCameraId);
	const nextCamera = cameras[(currentIndex + 1) % cameras.length];
	startCamera(nextCamera.deviceId);
});

startCamera();

takePhotoButton.addEventListener('click', async () => {
	takePhotoButton.disabled = true;
	switchCameraButton.disabled = true;
	cameraStatus.textContent = 'Saving photo…';
	try {
		if (!window.opener || window.opener.closed) throw new Error('The application is closed. Open the camera again from the application.');
		if (typeof window.opener.onCameraPhoto !== 'function') throw new Error('The application must provide an onCameraPhoto handler.');
		if (!cameraPreview.videoWidth || !cameraPreview.videoHeight) throw new Error('The camera has no image yet.');
		const canvas = document.createElement('canvas');
		canvas.width = cameraPreview.videoWidth;
		canvas.height = cameraPreview.videoHeight;
		canvas.getContext('2d').drawImage(cameraPreview, 0, 0);
		await window.opener.onCameraPhoto({
			dataUrl: canvas.toDataURL('image/jpeg', 0.95), mimeType: 'image/jpeg'
		});
		window.close();
	} catch (error) {
		cameraStatus.textContent = error.message;
		console.error(`[Camera] Capture failed: ${error.name}: ${error.message}`);
		takePhotoButton.disabled = false;
		switchCameraButton.disabled = cameras.length < 2;
	}
});
