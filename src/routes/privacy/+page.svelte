<!--
	The privacy policy, public (outside (app), so no login): the link on the
	Google OAuth consent screen for the Drive grant posters are saved with.
	Static — no data is read to render it.
-->
<svelte:head>
	<title>Privacy · PartyWeya backend</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<main class="mx-auto max-w-2xl space-y-5 px-5 py-12 text-sm leading-relaxed">
	<header class="space-y-1">
		<h1 class="text-2xl font-semibold">Privacy policy</h1>
		<p class="text-xs opacity-70">PartyWeya backend (backend.partyweya.com) · effective 28 December 2026</p>
	</header>

	<p>
		The PartyWeya backend is PartyWeya’s internal tool for keeping its listings of nights out in Kampala. It is used by PartyWeya’s own team, behind a login. This page
		explains what it does with Google account data.
	</p>

	<section class="space-y-2">
		<h2 class="text-base font-semibold">What Google access it asks for</h2>
		<p>
			One permission only: Google Drive’s <code>drive.file</code> scope, which lets an app see and change only the files it creates itself. The backend can’t see, open,
			change or delete anything else in the Drive.
		</p>
		<p>
			It is granted once, by PartyWeya’s owner, for the owner’s own Google account. The backend uses it for one thing: saving PartyWeya poster images (the flyers of
			listed nights) into a folder it creates in that Drive, “Posters - Library”, so PartyWeya’s design tools can open them. It never deletes them, and it changes no
			sharing settings.
		</p>
	</section>

	<section class="space-y-2">
		<h2 class="text-base font-semibold">What it stores</h2>
		<ul class="list-disc space-y-1 pl-5">
			<li>The refresh token Google issues for that permission, encrypted, so uploads keep working.</li>
			<li>The email address of the Google account that granted it, to check it is the owner’s.</li>
			<li>The IDs of the folder and the poster files it created.</li>
		</ul>
		<p>It stores no other Google data: no contacts, no other files, nothing from Gmail, Calendar or any other Google service.</p>
	</section>

	<section class="space-y-2">
		<h2 class="text-base font-semibold">Sharing and use</h2>
		<p>
			Google data is never sold, shared with anyone else, used for advertising, or used to train AI models. The backend’s use of information received from Google APIs
			adheres to the <a class="underline" href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noopener noreferrer"
				>Google API Services User Data Policy</a
			>, including the Limited Use requirements.
		</p>
	</section>

	<section class="space-y-2">
		<h2 class="text-base font-semibold">Removing access</h2>
		<p>
			The permission can be removed at any time from the Google Account’s security settings (“Your connections to third-party apps &amp; services”). The backend then
			stops uploading, and its stored token no longer works. Files already saved stay in the owner’s Drive, under the owner’s control.
		</p>
	</section>

	<section class="space-y-2">
		<h2 class="text-base font-semibold">Contact</h2>
		<p>Questions about this policy: <a class="underline" href="mailto:ysheikhm001@gmail.com">ysheikhm001@gmail.com</a>.</p>
	</section>
</main>
