# Putting the portal on a server

These steps are for one server that runs everything: the portal, its database, the virus scanner, HTTPS and the backups. Type or paste each command exactly, one line at a time, and press Enter. Words in CAPITALS are for you to replace.

If a command ends with `FAILED:`, stop there. The text after it says what to do.

## 1. What you need

| Thing | Details |
| --- | --- |
| A server | Ubuntu 24.04, 2 processors, 8 GB memory (4 GB is the least, the virus scanner needs about 2), 80 GB disk. Choose a data centre in India, because the logs must stay there. Choose sign-in as `root` with an SSH key. |
| Two web addresses | One for partners and candidates, for example `refer.company.com`. One for staff, for example `staff-refer.company.com`. |
| A safe place | A password manager, for two small files with the keys. |
| Two people | The portal needs at least two Super Admins, because one person cannot approve their own work. |

## 2. Point the web addresses at the server

Where you manage your domain, add two records:

| Type | Name | Value |
| --- | --- | --- |
| A | refer | the server's IP address (four numbers with dots) |
| A | staff-refer | the same IP address |

Do **not** add an AAAA record. With one, the portal would see many visitors as one person.

## 3. Prepare the server

On your computer, open Terminal (Mac) or PowerShell (Windows):

```sh
ssh root@SERVER_IP
```

Now you are on the server. Switch on automatic security updates and the firewall:

```sh
apt-get update && apt-get -y upgrade
apt-get install -y git curl openssl ufw unattended-upgrades
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443
ufw --force enable
reboot
```

Wait one minute and sign in again with the `ssh` command.

## 4. Download the portal

The code is in GitHub. Give this server permission to read it:

```sh
ssh-keygen -t ed25519 -N "" -f /root/.ssh/id_ed25519
cat /root/.ssh/id_ed25519.pub
```

Copy the line it shows. In GitHub open the `teamlink-app` repository, then Settings, Deploy keys, Add deploy key. Paste the line and leave "Allow write access" off. Then:

```sh
git clone git@github.com:mamatha-sys/teamlink-app.git /opt/teamlink
```

If it asks "Are you sure you want to continue connecting", type `yes`.

## 5. Install

```sh
cd /opt/teamlink/deploy
sudo ./install.sh
```

It asks for the two web addresses, an email and your company details, then works for 5 to 15 minutes. If it stops half way, run it again. Your answers are kept.

**Save the keys now.** On your own computer, in a new Terminal or PowerShell window:

```sh
scp root@SERVER_IP:/opt/teamlink/deploy/settings/server.env .
scp root@SERVER_IP:/opt/teamlink/deploy/settings/app.env .
```

Put both files in your password manager and delete them from your computer. If you lose them and the server breaks, **nobody can open your backups**. Never email them or put them in GitHub.

## 6. Make the first login

```sh
cd /opt/teamlink/deploy
sudo ./portal.sh admin "Full Name" name@company.com 9876543210
```

It shows a temporary password once. Open the staff address, sign in, choose your own password and set up two-step sign-in. Then add the second Super Admin on the Staff page.

## 7. Check before you tell anyone

```sh
sudo ./portal.sh status
sudo ./portal.sh backup
sudo ./portal.sh check-backup
```

- `status` must end with "The portal is working." and show every service as `Up`. The virus scanner (`clamav`) can take 10 minutes the first time.
- `check-backup` must end with "This backup is good."
- Open `https://refer.company.com`. You should see the partner sign-in with a lock in the address bar.
- Open `https://refer.company.com/staff`. It must say "This page does not exist."
- Open `https://staff-refer.company.com`. You should see the staff sign-in.

## Backups

The portal makes an encrypted backup every night at 2:30, India time: the database and all uploaded files. It reads each one back to check it, and keeps 30 days.

They are on the same server, so **copy one to another place every week.** If the server is lost, so are the backups on it. On your computer:

```sh
ssh root@SERVER_IP /opt/teamlink/deploy/portal.sh backups
scp -r root@SERVER_IP:/var/backups/teamlink/BACKUP_NAME .
```

Your hosting company may also sell daily copies of the whole server ("snapshots"). Switch them on too.

Once a month, run `sudo ./portal.sh check-backup`. It loads the latest backup beside the live data, checks every file and removes it again. The live portal keeps working.

### Restore a backup

This replaces **everything** in the portal with the backup. Work done after the backup is lost.

```sh
cd /opt/teamlink/deploy
sudo ./portal.sh backups
sudo ./portal.sh restore BACKUP_NAME
```

It first backs up what is there now, so you can undo a wrong restore by restoring that one. If the backup is damaged, the live data stays as it is.

### Move to a new server

1. Do steps 1 to 4 on the new server.
2. Send your two saved files and the backup from your computer:

   ```sh
   ssh root@NEW_IP "mkdir -p -m 700 /opt/teamlink/deploy/settings /var/backups/teamlink"
   scp server.env app.env root@NEW_IP:/opt/teamlink/deploy/settings/
   scp -r BACKUP_NAME root@NEW_IP:/var/backups/teamlink/
   ```
3. On the new server, run `sudo ./install.sh`. It asks nothing, because it finds your files.
4. Run `sudo ./portal.sh restore BACKUP_NAME`. Use the exact name: "latest" would be the new, empty portal.
5. Change the two A records to the new IP address.

## Updates

Choose a quiet time. The portal is closed for a few minutes and visitors see "TeamLink is being updated".

```sh
cd /opt/teamlink/deploy
sudo ./portal.sh update
```

It builds the new version while the old one still runs, makes a backup, changes the database and starts the new version. If the new version does not start, it puts the old version and the backup back by itself and says so.

If your connection drops during an update, sign in and run the same command again.

**Something is wrong after an update:**

```sh
sudo ./portal.sh rollback
```

This goes back one version and keeps today's data. If the data itself is wrong, run `rollback` and then `restore` with the backup made before the update. You lose the work done since then.

Run `update` at least once a month even without new features. It also brings security fixes for the parts the portal is built on.

## Everyday commands

All of them run in `/opt/teamlink/deploy`.

| To | Command |
| --- | --- |
| See if everything works | `sudo ./portal.sh status` |
| See error messages | `sudo ./portal.sh logs app` |
| Restart | `sudo ./portal.sh restart` |
| See all commands | `sudo ./portal.sh help` |

**Get a warning when the portal is down.** Use any uptime service and give it `https://refer.company.com/api/health`. It answers 200 when the portal reaches its database and files, and 503 when it does not. Look at `status` once a week as well: `backup` must not say `unhealthy`, which means there was no good backup for 26 hours.

**Change a setting.** Open the file with `sudo nano settings/app.env` or `sudo nano settings/server.env`, change it, press Ctrl+O, Enter, Ctrl+X, then run `sudo ./portal.sh restart`. `server/.env.example` lists every setting of the portal. Never change `DATA_KEY`, `BACKUP_KEY` or the two passwords. Save the files again in your password manager.

**Let only the office open the staff pages.** In `settings/server.env` set `STAFF_ALLOWED_IPS=203.0.113.5` with your office's fixed internet address (several with spaces between), then restart. People outside then see "This page does not exist." Do this only if your office address never changes.

## Logs

- Visits are kept for one year in the `web-logs` volume, without the secret part of consent and referral links. To read the latest: `docker exec teamlink-caddy-1 tail /var/log/caddy/access.log`
- Messages of each service are limited to 200 MB. They start again after an update.
- Who changed what is in the portal itself, on the Audit log page, and in every backup.

If someone breaks in or data leaks, the requirements name two deadlines: CERT-In within 6 hours and the Data Protection Board within 72 hours. Decide now who does this.
