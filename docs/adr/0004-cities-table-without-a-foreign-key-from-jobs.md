# The cities table is not referenced by a foreign key from jobs

Ingest upserts its static city table into `cities`, and the API reads the radius origin and validates a preferred location from it. Jobs keep their own `city`, `lat` and `lon` columns with no foreign key to `cities`, so the match query needs no extra join per job and job rows can be written without first writing their city.
