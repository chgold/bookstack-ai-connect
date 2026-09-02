# BookStack AI Connect

Sidecar exposing BookStack REST as Servio-Protocol tools.

## Free
- `bookstack.getBooks`, `getBook`
- `bookstack.getChapters`, `getChapter`
- `bookstack.getPages`, `getPage`
- `bookstack.getShelves`, `getAttachments`
- `bookstack.searchContent`

## Pro (`bookstack-ai-connect-pro`)
- `bookstack_pro.createBook`, `updateBook`, `deleteBook` (admin)
- `bookstack_pro.createChapter`, `deleteChapter` (admin)
- `bookstack_pro.createPage`, `updatePage`, `deletePage`
- `bookstack_pro.createShelf`, `uploadAttachment`

## Config
```
BOOKSTACK_BASE_URL=https://docs.example.com
BOOKSTACK_TOKEN_ID=<from Edit Profile → API Tokens>
BOOKSTACK_TOKEN_SECRET=<from same screen>
PORT=3111
```

## Run
```
npm install && npm start
```
