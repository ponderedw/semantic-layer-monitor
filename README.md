# Semantic layer monitor

A Cube Playground you can give to people: sign in with your own provider, and see only the data your account is allowed to see.

- **Explore**: drag measures, dimensions and filters into a query. Read the result as a table or a chart (line, area, columns, bars or pie, with stacking, ordering and labels), and see its SQL, its JSON and the model file behind it. The info button beside each cube and view lists its security rules, joins, measures, dimensions and segments, with their descriptions and SQL.
- **Key map**: which cube joins to which, and on what columns, in crow's-foot notation.
- **My Security**: what the sign-in sent about you, what OPA decided, and what Cube receives.
- **Security**, for admins only: what is defined in OPA, such as which role gets which groups.
- **View as…**, for admins only: see the monitor as another person, by their ID at your sign-in provider. A bar stays on top until you quit.
- **Ask**: questions in plain language, answered by running Cube queries as you, through your LiteLLM.

Tested with Cube Core 1.8.21.

## Try it locally

Needs only Docker.

```sh
docker compose up -d --build --wait
```

This starts Postgres with made-up school data, Cube, a stand-in for a sign-in provider, LiteLLM, and the monitor. For the assistant, LiteLLM needs a model provider. Put one of these in `.env` first:

```sh
ANTHROPIC_API_KEY=...
# or Bedrock, or any other LiteLLM model string with its credentials
CHAT_MODEL=bedrock/invoke/us.anthropic.claude-opus-5-5
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
```

Open <http://localhost:4100> and pick a person:

| Person | Group | `school_ids` | Sees |
| --- | --- | --- | --- |
| Dana | `district_admin` | | every school |
| Sam | `school_staff` | `3` | Lakeview Academy, without student names |
| Lee | `school_staff` | `1;2` | Riverside High and Oak Street Middle |
| Alex | `school_staff` | | nothing: Cube refuses the query |

The database is at `psql postgres://school:school@localhost:5433/school`. Change rows there, or the model in [local/cube/model](local/cube/model), and run a query again; Cube caches results for about 10 seconds. `docker compose restart cube` reloads the model, and `docker compose down -v` resets the data.

### A bigger example: the shop

[local/shop](local/shop/docker-compose.yml) has its own Postgres, Cube and monitor: a made-up shop with 23 tables, 33 foreign keys, 25 cubes and 7 views. There is no sign-in provider: you pick one of three built-in people.

```sh
docker compose stop monitor idp   # only if the example above is running: both use port 4100
docker compose -f local/shop/docker-compose.yml up -d --build --wait
```

Open <http://localhost:4100> and pick a person:

| Person | Group | `store_ids` | Sees |
| --- | --- | --- | --- |
| Ada | `admin` | | everything |
| Ben | `store_manager` | `1;2` | orders, payments, shipments, returns and employees of two stores |
| Cleo | `analyst` | | everything except salaries and customers' names and emails |

For the assistant, set `LITELLM_URL`, `LITELLM_TOKEN` and `LITELLM_MODEL` in `.env`, and start it with that file:

```sh
docker compose --env-file .env -f local/shop/docker-compose.yml up -d --build --wait
```

Cube's Playground is at http://localhost:4001, the SQL API at `psql postgres://cube:shop@localhost:15432/shop`, and the database at `psql postgres://shop:shop@localhost:5434/shop`. These show everything, without the rules for each person. Cube picks up changes to [the model](local/shop/model) by itself.

```sh
docker compose -f local/shop/docker-compose.yml down   # add -v to also delete the database's volume
```

### Without a sign-in provider: `--playground`

The shop's monitor runs with `--playground`. Use it with any Cube on your computer to get the same three people instead of a sign-in:

```sh
docker build -t semantic-layer-monitor .
docker run --rm -p 127.0.0.1:4100:4100 \
  -e CUBE_API_URL=http://host.docker.internal:4000 -e CUBE_API_SECRET=... \
  semantic-layer-monitor --playground
```

Your Cube's policies have to know their groups and `store_ids`. The flag ignores the `OIDC_`, `SSO_`, `OPA_` and `_GROUPS` settings and `MONITOR_CONFIG`. **Anyone who opens the page can be Ada**, so it only starts when `APP_URL` is on `localhost` or `127.0.0.1`. Publish the port on `127.0.0.1` too, as above, and use it with made-up data.

### Use your own Cube

Set these in `.env` and run `docker compose up -d --wait` again:

```sh
CUBE_API_URL=https://cube.example.com
CUBE_API_SECRET=...            # that Cube's CUBEJS_API_SECRET
CUBE_MODEL_PATH=/path/to/model # optional: shows the original files in Source
SECURITY_CONTEXT_MAP=...       # the attributes its policies read
```

Sign-in stays with the stand-in until you set the `OIDC_` lines, and **its made-up people then query real data**. Anyone at this computer can pick any of them, so keep it on this computer.

### Work on the monitor

With Node 22.13 or later, run the monitor and the stand-in sign-in outside Docker to get live reload:

```sh
docker compose stop monitor idp
cp .env.example .env          # set SESSION_SECRET (openssl rand -hex 32), uncomment the (npm) lines
npm install
npm run idp                   # keep it running
npm run dev                   # in a second terminal
```

`npm test` runs the unit tests. `npm run build && npm run test:e2e` drives the built app in Chrome, with a LiteLLM container of its own and a fake model; it needs Cube running, and uses its own ports, so the rest of the stack can stay up.

## How sign-in becomes row-level security

```
provider  --  groups, claims  -->  monitor  --  short-lived JWT per person  -->  Cube  -->  access_policy
```

1. The provider returns the person's `groups` and other claims.
2. The monitor maps them with `SECURITY_CONTEXT_MAP` and signs them with Cube's API secret. The browser never sees that token.
3. Cube's access policies filter rows and hide members. The assistant's queries take the same route.

The **My Security** page follows these steps for the person signed in. An attribute that was asked for but did not arrive shows as "not sent". Attributes are read at sign-in, so a change at the provider applies at the next one, at most `SESSION_HOURS` later.

### Your sign-in provider

Any OpenID Connect provider works.

1. Register a web app there, with the redirect URI `APP_URL/auth/callback`.
2. Set `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`. Set `OIDC_TOKEN_AUTH` to how the provider wants the secret: `post` (the default) or `basic`. For PKCE without a secret, leave `OIDC_CLIENT_SECRET` empty.
3. Have it send the person's groups as `groups`, and each attribute your policies need. Add the scopes that bring them to `OIDC_SCOPES`.
4. Name those attributes in `SECURITY_CONTEXT_MAP`, or pick them in the Python file.

### Your own rules in Python

When variables are not enough, describe the sign-in in a Python file and mount it into the image. It can set the provider (`SSO`) and OPA (`OPA`), and has five optional functions:

| Function | Runs | Returns |
| --- | --- | --- |
| `user_attributes(userinfo)` | at sign-in | the attributes to keep, from what the provider sent |
| `opa_input(user)` | before asking OPA | the `input` for OPA |
| `security_context(user, decision)` | after OPA answered | what Cube receives: `groups`, and any attributes |
| `security_overview(overview)` | when an admin opens Security | the tables to show there |
| `cube_groups(overview)` | when the info panel shows security rules | the groups your policies are written for |
| `attribute_values(overview)` | when an admin opens Ask | values to suggest for the attributes they can try |

Each can `raise PermissionError("why")` to turn someone away with that message.

```sh
cp config/monitor_config.example.py config/monitor_config.py   # git ignores the copy
echo 'MONITOR_CONFIG=/config/monitor_config.py' >> .env        # ./config is mounted at /config
docker compose up -d --build --wait
```

What the file sets wins over the environment. Read secrets with `os.environ`, so they stay out of the file.

### OPA

Set `OPA_URL`, `OPA_TOKEN` and `OPA_PATH` to let [Open Policy Agent](https://www.openpolicyagent.org) decide who gets which groups. The monitor posts `{"input": {"user": {...}}}` to `/v1/data/OPA_PATH`, and expects:

```json
{ "result": { "groups": ["school_staff"], "attributes": { "school_ids": ["3"] } } }
```

`"allow": false` with a `"reason"` refuses the person. For any other shape, use `opa_input` and `security_context` in the Python file.

The groups from OPA replace those of the sign-in. The monitor keeps an answer for 5 minutes, so a policy change reaches people who are already signed in. Signing in asks again at once, and so does reloading the page after a refusal. If OPA does not answer, nobody gets access until it does.

To show admins what is defined in OPA, set `ADMIN_GROUPS` and point `OPA_OVERVIEW_PATH` at a rule that returns tables. The Security page reads it each time it opens. Return other shapes through `security_overview` in the Python file:

```json
{ "result": [{ "title": "Groups by role", "note": "Optional", "columns": ["Role", "Groups"], "rows": [["Teacher", ["school_staff"]]] }] }
```

Without `ADMIN_GROUPS` nobody sees the page. It shows whatever the rule returns, so leave personal data out of the rule.

### Cube

Cube Core ignores groups until `cube.js` says where they are. Without this, a policy for a named group denies everyone:

```js
module.exports = {
  contextToGroups: ({ securityContext }) => securityContext?.groups || [],
}
```

Then write policies against the attributes:

```yaml
access_policy:
  - group: district_admin
    row_level: { allow_all: true }
  - group: school_staff
    row_level:
      filters:
        - member: school_id                       # must be this cube's own member
          operator: equals
          values: "{ securityContext.school_ids }" # a list; for one value use ["{ securityContext.school_id }"]
```

- A cube without an `access_policy` is open to everyone who signs in.
- To filter by a column of a joined cube, add a dimension for it, like `school_id` in [enrollments.yml](local/cube/model/cubes/enrollments.yml).
- Run Cube with `CUBEJS_DEV_MODE=false` and keep it off the public network. **In dev mode Cube does not check tokens**, so anyone who can reach it goes around the monitor.

## Security rules and viewing as someone else

Cube's API does not list access policies. The info panel therefore asks Cube, for each group that OPA defines (see `cube_groups` above) and your own, which rows and members someone with only that group would get. So it shows what Cube applies, not what a file says. Cube only writes the SQL for this and reads no data. The answers can be up to 5 minutes old.

**View as…** lets someone in `ADMIN_GROUPS` see the monitor as another person. It relies on a provider that lets an admin assume another user, so the provider decides who may do that and vouches for the person:

1. Enter the person's ID at the provider. The monitor links to `SSO_ASSUME_URL` with that ID.
2. Assume the person there. `SSO_ASSUME_HINT` can say how.
3. Back in the monitor, select **Continue**. It signs you out and in again, and the provider answers with the assumed person. Any other ID than the one you entered is refused. If the person has no access to the monitor's app, you see the permission error.

The person's attributes go through the same steps as at their own sign-in, OPA included, and Cube gets their identity. To go back, return to your own account at the provider (`SSO_REVERT_HINT` can say how), then **Quit view as**. That signs you out and in again, and lets only your own account back in. The monitor checks that you are an admin when you start, and logs who viewed as whom.

It needs `SSO_ASSUME_URL` and `CUBE_API_SECRET`.

## Settings

[.env.example](.env.example) describes every variable. The main choice is how the monitor signs in to Cube:

| | `CUBE_API_SECRET` | `CUBE_API_TOKEN` |
| --- | --- | --- |
| What it is | Cube's `CUBEJS_API_SECRET` | A token someone already signed |
| Row-level security | Per person | The same for everyone |

Model files come from `CUBE_MODEL_PATH`, or from the Playground of a dev-mode Cube. When a file is in neither, Source shows a YAML definition rebuilt from Cube's API. It has the SQL, joins, dimensions and measures, but not comments, access policies, `sql_table` or hidden members. Limit both with `MODEL_SOURCE_GROUPS`: a file is shown whole, including parts of the model that a policy hides elsewhere.

## The assistant

The assistant reaches both its model and its tools through [LiteLLM](https://docs.litellm.ai/docs/mcp):

```
              /v1/messages              the chosen model
monitor  -->  LiteLLM  ------------>
              /mcp                      monitor's own /mcp  -->  Cube, as the signed-in person
```

The monitor publishes its Cube tools as an MCP server at `/mcp`. With each request it sends LiteLLM a token that names the person, valid for 15 minutes, and LiteLLM passes it on to that server only. So row-level security holds although everyone shares one LiteLLM key.

1. Register the monitor in LiteLLM's config, or under **MCP Servers** in its UI:

   ```yaml
   mcp_servers:
     cube:                                   # same as LITELLM_CUBE_SERVER
       url: https://monitor.example.com/mcp  # as LiteLLM reaches it
       transport: http
   ```

   LiteLLM gives an MCP call 60 seconds. Set `LITELLM_MCP_CLIENT_TIMEOUT=200` on it if your Cube queries can take longer.

   If LiteLLM cannot reach the monitor, skip this step and set `LITELLM_CUBE_SERVER=` to nothing. The monitor then runs the Cube tools itself, and still as the person asking.

   To use a Cube server you already have in LiteLLM instead, set `LITELLM_CUBE_SERVER` to its name and `LITELLM_CUBE_TOKEN_HEADER=x-cube-token`. The monitor signs a Cube token for the person asking, valid for 15 minutes, and sends it in that header. The server must have a `run_query` tool that takes Cube's GraphQL, and use the header's value as its Cube token. In LiteLLM, list the header under the server's **extra headers** (`extra_headers: [x-cube-token]`): otherwise LiteLLM drops it without an error, and the server queries Cube without the person's access. These queries cannot be opened in Explore.

2. Create a virtual key that may use the model and this server.
3. Set `LITELLM_URL`, `LITELLM_TOKEN` and `LITELLM_MODEL`, a `model_name` from LiteLLM.

`LITELLM_MCP_SERVERS` offers more of LiteLLM's servers to the assistant. **Row-level security does not cover those**: each answers with whatever access LiteLLM has to it. Do not add a server that queries Cube with a token of its own.

Questions, model names and the query results needed for an answer go to LiteLLM and on to the provider behind that model, so check that this fits your rules before using real student or customer data. LiteLLM may also log them.

Everyone can pick any chat model that LiteLLM lists for the key, and `LITELLM_MODEL` is the default. To offer fewer models, limit the key in LiteLLM. LiteLLM gives no price for a streamed answer, so the one shown is its token counts at its own prices (`/model/info`). The time is measured by the monitor, tools included. Open a tool call to see its input and output.

`ADMIN_GROUPS` can **try other attributes**: ask as if the provider had sent other values. OPA and the Python file then decide what Cube receives, as at a real sign-in, so an admin can see more or less than with their own account. This affects only the assistant, and needs `CUBE_API_SECRET`. Groups can be edited only when there is no OPA to decide them.

Conversations are kept in the monitor's memory for two hours. They are lost on restart, and several replicas need sticky sessions.

## Deploy

The image is [`pondered/semantic-layer-monitor`](https://hub.docker.com/r/pondered/semantic-layer-monitor), for amd64 and arm64. On the server, put these side by side:

- `docker-compose.prod.yml`
- `.env`, from `.env.example`. There are no sample values to fall back to, so set your Cube and sign-in.
- `config/monitor_config.py`, if you use one, with `MONITOR_CONFIG=/config/monitor_config.py` in `.env`

```sh
docker compose -f docker-compose.prod.yml up -d --wait
```

Run it again to update to the latest image, or set `MONITOR_VERSION=0.1.0` to stay on one version. `CUBE_MODEL_PATH` in `.env` is optional: a folder on the server with Cube's model files. The image holds neither that nor the Python file, nor anything about your organization.

It listens on `127.0.0.1:4100` for an HTTPS proxy on the same machine. Set `MONITOR_LISTEN=0.0.0.0:4100` for one elsewhere.

Put it behind HTTPS and set `APP_URL` to the public `https://` address; that also makes the cookies secure.

### Publishing the image

A push to `main` that changes the app runs the types and unit tests, then publishes `latest` and the version in `package.json`. Raise that version for each release, or its tag is overwritten. The repository needs the secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`.
