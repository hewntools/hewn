### Changes

- **Reading List shows book covers** from Open Library, for a book with an ISBN. Type the ISBN when you add a book, under the book you're reading (Add ISBN…), or when you mark one finished. An agent sets it with `set_isbn`. A book without a cover keeps its drawn one.
- **Reading List's update waits until you allow two sites.** It gets its covers from covers.openlibrary.org and archive.org. Update opens the update's page, where you allow them. Until you do, the version you have keeps working.
- **A book is removed with its ✕, at once, with Undo.** Want to read, Reading now and Finished each have a ✕ at the end of a book's row. Undo puts the book back as it was, with its place, rating and dates. Agents have the same through `restore_book`.
