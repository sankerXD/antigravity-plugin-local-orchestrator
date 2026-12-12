import test from "node:test";
import assert from "node:assert/strict";
import {webSearch,queryText} from "../src/web-search.mjs";
test("reject common private search values",()=>{
  for(const q of ["127.0.0.1","a@b.com","/private/tmp","Authorization Bearer X","sk-example","https://example.com","abc.local","x\ny"])
    assert.throws(()=>queryText(q));
  assert.equal(queryText("Node ERR_REQUIRE_ESM"),"Node ERR_REQUIRE_ESM");
});
test("search restricts destinations, reads result ids and caps calls",async()=>{
  const urls=[],log=[];
  const web=webSearch(async url=>{
    urls.push(url);
    return url.includes("bing.com")?
      "<item><title>bad</title><link>https://127.0.0.1/</link></item><item><title>docs</title><link>https://nodejs.org/api/fs.html</link></item>":
      "<script>bad</script><p>documentation</p>";
  });
  const search=()=>web.execute("web_search",{query:"fs readFile",source:"web"},null,log);
  const {results}=JSON.parse(await search());
  assert.equal(results[0].readable,false);
  await assert.rejects(web.execute("read_result",{id:"https://example.com"},null,log));
  const page=JSON.parse(await web.execute("read_result",{id:results[1].id},null,log));
  assert.equal(page.body,"documentation");
  for(let i=0;i<4;i++)await search();
  await assert.rejects(search());
  assert.equal(urls.length,6);
});
