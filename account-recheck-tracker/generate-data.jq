def tier:
  (.impressions // 0) as $n
  | if $n >= 10000 then "10K+"
    elif $n >= 5000 then "5K+"
    elif $n >= 3000 then "3K+"
    elif $n >= 2000 then "2K+"
    elif $n >= 1000 then "1K+"
    elif $n >= 500 then "500+"
    elif $n >= 300 then "300+"
    elif $n >= 200 then "200+"
    elif $n >= 100 then "100+"
    elif $n >= 1 then "1-99"
    else "0 impressions"
    end;

def group:
  if .dest == "AG" then "AG Sent"
  elif .dest == "IQ" then "IQ Sent"
  elif .dest == "CI" and .sold == true then "CI Sold"
  elif .sold == true and ((.dest // "") == "") then "Other Sold"
  else null
  end;

map(
  select(
    .dest == "AG"
    or .dest == "IQ"
    or (.dest == "CI" and .sold == true)
    or (.sold == true and ((.dest // "") == ""))
  )
  | {
      id: (.id // .email),
      group: group,
      tier: tier,
      impressions: (.impressions // 0),
      email,
      password,
      recovery,
      recoveryPassword,
      recoveryUrl,
      totp,
      backupCodes,
      appPassword,
      proxy,
      proxyCountry,
      sourceUrl,
      testedBy,
      destAt,
      soldAt
    }
)
| sort_by(.group, -(.impressions), .email)
