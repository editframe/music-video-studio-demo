# Hosted Music Video Studio

Use one VM with persistent storage. The HTTPS gateway serves the compiled app and authenticates requests for the app, media, and API. The Node service joins only the private container network. The data directory on the VM holds uploaded media, rooms, guest links, and render jobs.

## Build a release

```sh
revision=$(git rev-parse --short=12 HEAD)
docker build --target api --tag "music-video-studio-api:$revision" .
docker build --target web --tag "music-video-studio-web:$revision" .
docker save "music-video-studio-api:$revision" "music-video-studio-web:$revision" | gzip > "studio-$revision.tar.gz"
```

Transfer the archive and [`start.sh`](start.sh) to the demo VM. Import the images with `sudo docker load --input studio-<revision>.tar.gz`, substituting the archive you transferred. Place the script in `/opt/music-video-studio/` with the two runtime files below. Restrict both files to the host administrator.

- **`api.env`** holds the dedicated demo organization key as `EDITFRAME_API_KEY` and, when enabled, the generation service credential as `CREATIVE_API_KEY`.
- **`users.caddy`** holds one username and bcrypt hash per line, separated by a space. Generate the hash with Caddy’s `caddy hash-password` command and supply the password on standard input. Share the login through a private channel.

Run `sudo /opt/music-video-studio/start.sh <revision> <public-address>`. Replace `<revision>` with the tag used above and `<public-address>` with the VM's static IP or a hostname pointing to it. Allow TCP 80 and 443 to the gateway for HTTPS and certificate renewal. Keep the TLS volume and `/var/lib/music-video-studio` across releases.

## Editframe account sign-in

The gateway can use Editframe sign-in for the Studio, its media, and its API. Use the existing dedicated Studio organization. Give each collaborator an editor role through an Editframe organization invitation. Studio continues to use the dedicated server-side render key for exports.

Configure the Editframe API release with `telecine:studioAuthOrganizationId` set to the Studio organization's ID and `telecine:studioAuthCallbackUrl` set to the Studio public HTTPS origin followed by `/auth/editframe/callback`. In the Studio host's `api.env`, set `EDITFRAME_STUDIO_ORIGIN` to `https://editframe.com` and `EDITFRAME_STUDIO_ORG_ID` to the same organization ID. Generate a separate random value for `STUDIO_SESSION_SECRET` with `openssl rand -base64 48` and store it only on the Studio host. The startup script takes Studio's origin from its `<public-address>` argument.

Keep the existing `users.caddy` file available for rollback. Once the Editframe connect and exchange routes are live, run `sudo /opt/music-video-studio/start.sh <revision> <public-address> editframe`. Test an existing room link while signed out, then sign in as two Studio organization editors and verify that a cloud render from their room completes. Run the original two-argument command to switch the gateway back to its existing logins if cutover fails.

### Guest sharing

In Editframe sign-in mode, open **Share project** in an editing room. Create a **Viewer** link for playback and review or an **Editor** link for changing the cut with the room’s existing media. Anyone holding the link can use it without signing in. The **Studio team link** requires an eligible Editframe account. Signed-in editors manage uploads, generation, and exports.

A room can have one active link per guest role. Revoke a link to disconnect guests using it. Create a new link to share that role again. During a cutover, verify both roles in separate signed-out browsers and check that guests can open only their shared room.

For the original login mode, verify that the site requires a login, open the starter in two browsers, and queue an Editframe Cloud render. Remove a row from `users.caddy` or replace its hash and reload the gateway to revoke or rotate a login. Drain the render queue before rotating its API key so jobs created with the prior key can finish.

## Live Demo Deployment Over IAP (`editframe-sandbox`)

The live Studio runs both Docker containers on `music-video-studio` (`35.209.33.199`) in GCP project `editframe-sandbox`, zone `us-central1-a`.

1. From a clean, tested release commit, build and upload both images over IAP:

```sh
set -euo pipefail
cd /home/collin/Editframe/music-video-studio-demo
rev=$(git rev-parse --short=12 HEAD)
bundle=$(mktemp -d)
docker build --target api -t "music-video-studio-api:$rev" .
docker build --target web -t "music-video-studio-web:$rev" .
docker save "music-video-studio-api:$rev" "music-video-studio-web:$rev" |
  gzip > "$bundle/studio-$rev.tar.gz"
gcloud compute scp --project editframe-sandbox --zone us-central1-a \
  --tunnel-through-iap "$bundle/studio-$rev.tar.gz" "$PWD/deploy/start.sh" \
  music-video-studio:~/
```

2. Let render and generation jobs finish. SSH into the VM, record the current revision from `/opt/music-video-studio/revision` for rollback, and activate the uploaded images (replace `NEW_REV` with the `rev` value from step 1):

```sh
gcloud compute ssh music-video-studio --project editframe-sandbox \
  --zone us-central1-a --tunnel-through-iap
sudo cat /opt/music-video-studio/revision
sudo docker load -i "$HOME/studio-NEW_REV.tar.gz"
sudo install -m 755 "$HOME/start.sh" /opt/music-video-studio/start.sh
sudo /opt/music-video-studio/start.sh NEW_REV 35.209.33.199 editframe
```

3. Confirm both containers run the new tag. Open **The Last Greenhouse** signed out (`/studio/the-last-greenhouse`) and confirm it redirects to login. Sign in, check playback and guest permissions, and complete an Editframe Cloud render. To roll back, rerun `start.sh` with the previous revision and the same `editframe` argument:

```sh
sudo /opt/music-video-studio/start.sh PREV_REV 35.209.33.199 editframe
```

Reuse the VM’s existing `/opt/music-video-studio/api.env`, persistent `/var/lib/music-video-studio` directory, and TLS volume. Keep the previous images available until verification passes.
