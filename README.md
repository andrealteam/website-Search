# Business Finder

Search for any type of business, or a business by name, in any city or neighbourhood. Filter by website, call, view websites, and export the list.

## Start

Requires [Node.js](https://nodejs.org) 20.12 or newer.

- **Windows:** double-click `start.bat`. It installs what is needed the first time and opens your browser.
- **Any system:** run `npm install` once, then `npm start`, and open http://localhost:8765

If port 8765 is taken, set another one with the `PORT` environment variable.

## Features

| Feature | How it works |
| --- | --- |
| Business search | Type a category ("gym", "dentist") or a name ("Starbucks"), plus a location. Common misspellings are corrected. |
| Website filter | Any, has a website, website to confirm, website not found yet, or confirmed no website. A Facebook, Zomato or similar page does not count as a website; it is shown separately. |
| Current location | The target button in the "Where" field searches around you. Your browser asks for permission first. The position is rounded to about 100 m, and OpenStreetMap is asked for its name. |
| Missing websites | When a listing has no website, the app looks for one. See "How websites are found". |
| Contact numbers | Shown in international format, with email addresses where available. |
| Call | Opens your device's calling app. On a computer without one, scan the QR code with your phone. |
| Website view | Opens beside the list. Sites that refuse embedding are shown as a preview copy. |
| Export | Excel or CSV. Exports every result that matches the current filters, up to 50,000. |
| Leads | Set a status or note on any result to save it. The Leads tab lists, filters and exports them. |
| Map | Numbered pins match the list. |
| Test websites | Visits each website in the list and reports which ones no longer work. |
| Search in results | Type part of a name, type, street, PIN code or phone number above the list. It searches all pages, and the counts and exports follow it. |
| Also | Category filter, radius, sorting, recent searches, and searches you can bookmark. |

## How websites are found

The public listing is often missing a website that Google knows about. For each result on screen without one, the app tries likely addresses based on the business's social pages, email and name, and reads those pages. It also checks whether another listing with the same phone number and name has a website:

- **Found and verified:** the page shows the business's own phone number, email, or name and postcode. It counts as a website.
- **From another listing:** a second listing of the same business has it. It counts as a website.
- **Is this theirs?** The address fits, but the page proves nothing (for example "Launching soon"). Choose Yes or No.
- **Website not found yet:** nothing was found, which does **not** mean there is none. Use "Check Google", then "Set".
- **No website (confirmed):** you said so, or Google lists the business without a website. Only these appear under "Confirmed no website".

Your own answers always win and are remembered. Automatic checks are repeated after 30 days. Results on screen are checked automatically; "Find all websites" checks up to 1,000 results of the current search.

### Optional: check with Google

Free data cannot settle every business. Google's official Places API can be asked about the ones still unknown:

1. In [Google Cloud](https://console.cloud.google.com/), create a project, turn on billing and enable "Places API (New)".
2. Create an API key and restrict it to that API.
3. Put it in `.env` after `GOOGLE_PLACES_API_KEY=` and restart the app. Keep the key private.

The app counts its requests and stops at `GOOGLE_MONTHLY_LIMIT` (1,000 by default, Google's monthly free allowance for this data; 7,000 for accounts on India pricing). It only counts its own requests, so do not share the key with other software.

Google does not allow its content to be stored or exported. Websites from Google are therefore shown until you close the app, and left blank in exports ("Has website" still says Yes). Open the site and choose Save to record the address yourself.

## Where data is saved

Leads, website answers and recent searches are saved in files under `data/`, or in MongoDB if you connect it. Downloaded map data always stays in `data/cache`, because it can be downloaded again.

To use MongoDB:

1. Create a free M0 cluster at [MongoDB Atlas](https://www.mongodb.com/atlas), or install MongoDB Community Server.
2. Copy `.env.example` to `.env` and put your connection string after `MONGODB_URI=`. Keep this file private.
3. Restart the app. Saved leads are copied over on the first connection, and the footer shows "Saved in: MongoDB".

If the connection fails, the app says why and stops, so leads never end up split between two places.

## Cost: free

No API keys, accounts or subscriptions are needed. The Google check is optional; it needs a billing account, and costs nothing while you stay inside the free allowance.

| Part | Service | Cost and conditions |
| --- | --- | --- |
| Business data | [Overture Maps](https://docs.overturemaps.org/guides/places) | Free open data, updated monthly. Keep the credit in the footer. |
| Finding locations | [Nominatim](https://operations.osmfoundation.org/policies/nominatim/) (OpenStreetMap) | Free, at most 1 request per second. The app keeps to this. |
| Location suggestions | [Photon](https://photon.komoot.io) | Free for reasonable use, no guarantee of availability. |
| Map images | [OpenStreetMap tiles](https://operations.osmfoundation.org/policies/tiles/) | Free for light use with credit shown. |
| Database (optional) | MongoDB Atlas M0 or Community Server | Free. M0 includes 512 MB. |
| Software | Node.js, DuckDB, Leaflet and small libraries | Free and open source. |

What can still cost money: your internet connection, and the calls themselves at your phone operator's normal rates.

## Limitations

- **The data is not complete or live.** Some businesses are missing, closed or have an old number. In a test area (Indiranagar, Bangalore), 78% of listings had a phone number and 52% had some web link. Coverage differs by place.
- **"Website not found yet" is common.** In a test of about 600 gyms and dentists in Kolkata and Bengaluru, the free checks left most unlisted businesses unresolved. Only Google or a person can settle those.
- **No ratings, reviews, photos or opening hours.** The free data does not include them.
- **The first search in an area downloads its data.** This took 14 to 50 seconds in tests. Later searches there take about a second or less. The latest 40 areas are kept in `data/cache`, which is safe to delete.
- **One search covers at most about 30 km around a centre.** Search a large region city by city.
- **Some preview copies look incomplete.** Use "Open in new tab" for the full site.
- **On your own computer it needs no login** and only accepts connections from that computer. Online it always asks for the password; see below. Heavy use would need your own location service.
- **Calling rules apply.** Before sales calls, check the rules where you operate, such as do-not-call registers.

### If you need Google's data later

Google Places has wider and fresher coverage, plus ratings and hours, but needs a billing account. Phone numbers and websites are, as far as we know, billed at its Enterprise rate: [1,000 free requests a month, or 7,000 on India pricing](https://developers.google.com/maps/billing-and-pricing/pricing-categories), then [about $35 per 1,000](https://developers.google.com/maps/billing-and-pricing/pricing). Check current prices first. Its terms also restrict storing and exporting results, so the app uses it only to check for websites.

## For developers

- `server.js`: web server and API
- `lib/places.js`: downloads, caches and searches business data
- `lib/remote.js`: lets DuckDB read files from the internet
- `lib/categories.js`: everyday words mapped to data categories; add your own here
- `lib/geocode.js`, `lib/website.js`, `lib/format.js`: locations, website viewing, exports
- `lib/finder.js`: finds missing websites
- `lib/google.js`: the optional Google check
- `lib/store.js`: saves leads to files or MongoDB
- `public/`: the interface, with no build step
- `npm test`: automated tests, no internet needed
- `npm run check-mongo`: tries out your MongoDB connection
- `lib/auth.js`: the login; `api/index.js` and `vercel.json`: running on Vercel
- `data/leads.json`: your leads when MongoDB is not used; back this up

## Putting it online with Vercel

Vercel's free Hobby plan is only for personal or non-commercial use. Work for a company needs the paid Pro plan.

1. Create a free cluster on [MongoDB Atlas](https://www.mongodb.com/atlas), preferably in Mumbai. Add a database user, and under **Network Access** allow `0.0.0.0/0` (Vercel has no fixed address, so the database password must be long and random).
2. Put the connection string in `.env` as `MONGODB_URI` and run `npm run check-mongo`. It uses a separate database and removes it afterwards. Starting the app once then copies your saved leads to MongoDB.
3. Sign in to [Vercel](https://vercel.com) with GitHub, choose **Add New > Project** and import the repository. Leave the build settings as they are.
4. Under **Environment Variables** add:
   - `MONGODB_URI`: the connection string
   - `APP_PASSWORD`: the password for opening the app, at least 10 characters
   - `GOOGLE_PLACES_API_KEY`: optional
5. Choose **Deploy**. Later pushes to `main` update the site by themselves. After changing a variable, redeploy.

Good to know:

- Everybody uses the same password and sees the same leads. Changing `APP_PASSWORD` signs everybody out.
- Downloaded areas are kept in MongoDB, up to 250 MB; the oldest are removed first. The first search in a new area can take up to a minute.
- Never put `.env` on GitHub.
