The main UX issue is that the app asks users to align their face within a circle, which is unnecessary since the goal is to scan teeth, not the full face. A teeth-specific overlay would be more appropriate and intuitive.

Another concern is that when the link is reused, it still asks for the date of birth again instead of directly proceeding to the image scan. This creates friction and frustration, so some form of data persistence or storage should be implemented.

There should also be an option for users to upload images from their gallery, and machine learning models can be used to validate whether the uploaded images meet the required angle and quality.

The second step clearly outlines five image angles with numbered slots and a progress bar. However, there is no fallback if the device lacks a camera or if permissions are blocked, as shown by the “No camera found” message. The interface often remains stuck on “Loading face detection”, and users may miss the camera permission prompt since it appears subtly below the main interface.

Capturing upper and lower jaw images requires tilting the phone inside the mouth, which introduces technical challenges such as motion blur, poor lighting, and autofocus issues. The app should provide real-time feedback (like vibration or audio cues) to help users stabilize the camera and automatically capture images when alignment and sharpness are optimal.

The application depends heavily on WebRTC/Web API camera access, which may not work across all devices or restricted networks. Proper handling of permissions and broader compatibility is essential.

Finally, the app should include a demo (video or visual guide) showing how to take each scan, so users clearly understand how to capture the required images.