# The service names determine the package names. Never take registry paths from an artifact.
services=(api web worker migrate)

validate_manifest() {
  jq -ecs --arg repo "$1" --arg id "$2" --arg sha "$3" --arg run "${4:-}" --arg attempt "${5:-}" '
    def positive: type == "string" and test("^[1-9][0-9]*\\z");
    select(length == 1) | .[0] |
    select(keys == ["images","platform","repository","repository_id","run_attempt","run_id","sha","version"]
      and .version == 1 and .platform == "linux/amd64"
      and .repository == $repo and .repository_id == $id and (.repository_id | positive)
      and .sha == $sha and (.sha | test("^[0-9a-f]{40}\\z"))
      and (.run_id | positive) and (.run_attempt | positive)
      and ($run == "" or .run_id == $run) and ($attempt == "" or .run_attempt == $attempt)
      and (.images | keys == ["api","migrate","web","worker"]
        and all(.[]; type == "string" and test("^sha256:[0-9a-f]{64}\\z"))))
  ' 2>/dev/null || { echo 'error: invalid release manifest' >&2; return 1; }
}

manifest_digests() {
  jq -r '.images | [.[$ARGS.positional[]]] | join(" ")' --args "${services[@]}" <<<"$1"
}

inspect_digest() {
  skopeo inspect --no-tags "docker://$1" |
    jq -er 'select(.Os == "linux" and .Architecture == "amd64") | .Digest |
      select(test("^sha256:[0-9a-f]{64}\\z"))'
}
