# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: workspace-journey.spec.ts >> owner workspace journey against a migrated local API
- Location: e2e\workspace-journey.spec.ts:6:1

# Error details

```
Test timeout of 100000ms exceeded.
```

```
Error: locator.selectOption: Test timeout of 100000ms exceeded.
Call log:
  - waiting for getByLabel('Available time', { exact: true })

```

# Page snapshot

```yaml
- generic:
  - generic:
    - generic:
      - link [aria-hidden]:
        - /url: "#main-content"
        - text: Skip to content
      - complementary [aria-hidden]:
        - link:
          - /url: /
          - generic: VOXORA
        - navigation:
          - generic:
            - paragraph: Workspace
            - link:
              - /url: /app
              - text: Overview
            - link:
              - /url: /app/studio
              - text: Receptionist Studio
            - link:
              - /url: /app/calls
              - text: Call history
            - link:
              - /url: /app/appointments
              - text: Appointments
            - link:
              - /url: /app/customers
              - text: Customers
            - link:
              - /url: /app/leads
              - text: Leads & messages
            - link:
              - /url: /app/escalations
              - text: Escalations
            - link:
              - /url: /app/analytics
              - text: Analytics
          - generic:
            - paragraph: Business
            - link:
              - /url: /app/onboarding
              - text: Onboarding
            - link:
              - /url: /app/services
              - text: Services
            - link:
              - /url: /app/staff
              - text: Staff
            - link:
              - /url: /app/hours
              - text: Hours & holidays
            - link:
              - /url: /app/knowledge
              - text: Knowledge
            - link:
              - /url: /app/integrations
              - text: Integrations
            - link:
              - /url: /app/settings
              - text: Business settings
      - generic:
        - banner [aria-hidden]:
          - generic:
            - generic: Harbor Clinic
            - generic: / Appointments
          - generic:
            - generic: Activated
            - button
            - button
        - main:
          - generic [aria-hidden]:
            - generic:
              - button: Back
              - heading [level=1]: Appointments
              - paragraph: Availability and appointments in UTC.
            - button: Book appointment
          - generic:
            - generic [aria-hidden]:
              - heading [level=2]: Schedule
            - group [aria-hidden]:
              - button [pressed]: Calendar
              - button: List
            - region "Appointment calendar":
              - generic:
                - button [aria-hidden]
                - strong: December 2026
                - button [aria-hidden]
              - generic [aria-hidden]:
                - generic: Mon
                - generic: Tue
                - generic: Wed
                - generic: Thu
                - generic: Fri
                - generic: Sat
                - generic: Sun
                - button:
                  - generic: "1"
                - button:
                  - generic: "2"
                - button:
                  - generic: "3"
                - button:
                  - generic: "4"
                - button:
                  - generic: "5"
                - button:
                  - generic: "6"
                - button:
                  - generic: "7"
                - button:
                  - generic: "8"
                - button:
                  - generic: "9"
                - button:
                  - generic: "10"
                - button:
                  - generic: "11"
                - button:
                  - generic: "12"
                - button:
                  - generic: "13"
                - button:
                  - generic: "14"
                - button:
                  - generic: "15"
                - button:
                  - generic: "16"
                - button:
                  - generic: "17"
                - button:
                  - generic: "18"
                - button:
                  - generic: "19"
                - button:
                  - generic: "20"
                - button:
                  - generic: "21"
                - button:
                  - generic: "22"
                - button:
                  - generic: "23"
                - button [pressed]:
                  - generic: "24"
                - button:
                  - generic: "25"
                - button:
                  - generic: "26"
                - button:
                  - generic: "27"
                - button:
                  - generic: "28"
                - button:
                  - generic: "29"
                - button:
                  - generic: "30"
                - button:
                  - generic: "31"
            - heading [level=3] [aria-hidden]: Appointments for 2026-12-24
            - generic [aria-hidden]:
              - strong: No appointments on this day
    - region "Notifications":
      - list
  - dialog "Book appointment" [ref=f9e2]:
    - generic [ref=f9e3]:
      - generic [ref=f9e4]: VOXORA
      - heading "Book appointment" [level=2] [ref=f9e8]
      - paragraph [ref=f9e9]: Times come from the business availability API.
    - button "Close dialog" [ref=f9e10] [cursor=pointer]
    - generic [ref=f9e14]:
      - generic [ref=f9e15]:
        - generic [ref=f9e16]:
          - generic [ref=f9e17]: Service
          - combobox "Service" [ref=f9e18]:
            - option "Consultation" [selected]
        - generic [ref=f9e19]:
          - generic [ref=f9e20]: Staff
          - combobox "Staff" [ref=f9e21]:
            - option "Any staff" [selected]
            - option "Casey"
      - generic [ref=f9e22]:
        - generic [ref=f9e23]: Appointment date
        - textbox "Appointment date" [active] [ref=f9e24]: 2026-12-27
      - generic [ref=f9e25]:
        - generic [ref=f9e26]: Available time
        - combobox "Available time" [ref=f9e27]:
          - option "Select a time" [selected]
          - option "9:00 AM · Casey"
          - option "9:15 AM · Casey"
          - option "9:30 AM · Casey"
          - option "9:45 AM · Casey"
          - option "10:00 AM · Casey"
          - option "10:15 AM · Casey"
          - option "10:30 AM · Casey"
          - option "10:45 AM · Casey"
          - option "11:00 AM · Casey"
          - option "11:15 AM · Casey"
          - option "11:30 AM · Casey"
          - option "11:45 AM · Casey"
          - option "12:00 PM · Casey"
          - option "12:15 PM · Casey"
          - option "12:30 PM · Casey"
          - option "12:45 PM · Casey"
          - option "1:00 PM · Casey"
          - option "1:15 PM · Casey"
          - option "1:30 PM · Casey"
          - option "1:45 PM · Casey"
          - option "2:00 PM · Casey"
          - option "2:15 PM · Casey"
          - option "2:30 PM · Casey"
          - option "2:45 PM · Casey"
          - option "3:00 PM · Casey"
          - option "3:15 PM · Casey"
          - option "3:30 PM · Casey"
          - option "3:45 PM · Casey"
          - option "4:00 PM · Casey"
          - option "4:15 PM · Casey"
          - option "4:30 PM · Casey"
      - generic [ref=f9e28]:
        - generic [ref=f9e29]:
          - generic [ref=f9e30]: Customer name
          - textbox "Customer name" [ref=f9e31]
        - generic [ref=f9e32]:
          - generic [ref=f9e33]: Customer phone
          - textbox "Customer phone" [ref=f9e34]
      - generic [ref=f9e35]:
        - button "Back" [ref=f9e36] [cursor=pointer]
        - button "Confirm booking" [disabled] [ref=f9e39]
```

# Test source

```ts
  1   | import {expect,test} from "@playwright/test"
  2   | import {spawn} from "node:child_process"
  3   | import {randomUUID} from "node:crypto"
  4   | import {resolve} from "node:path"
  5   | 
  6   | test("owner workspace journey against a migrated local API", async ({page},info)=>{
  7   |  test.skip(!process.env.VOXORA_BROWSER_PYTHON || info.project.name!=="desktop","Set VOXORA_BROWSER_PYTHON for the isolated API")
  8   |  test.setTimeout(100000)
  9   |  const server=spawn(process.env.VOXORA_BROWSER_PYTHON!,["-B",resolve("../backend/tests/browser_server.py")],{env:{...process.env,VOXORA_BROWSER_TEST:"1"},stdio:"ignore"})
  10  |  const url="http://127.0.0.1:8016"
  11  |  const button=(name:string)=>page.getByRole("button",{name,exact:true})
  12  |  const field=(name:string)=>page.getByLabel(name,{exact:true})
  13  |  const navigate=async(path:string)=>{await page.goto("/app/"+path);await expect(page.locator(".portal-content h1")).toBeVisible()}
  14  |  const done=async()=>{await button("Done").click()}
  15  |  const capture=async(name:string)=>page.screenshot({path:info.outputPath(name+".png"),fullPage:true})
  16  |  const errors:string[]=[]
  17  |  page.on("pageerror",e=>errors.push(e.message))
  18  |  try{
  19  |  await expect.poll(async()=>{try{return (await page.request.get(url+"/health/live")).ok()}catch{return false}},{timeout:20000}).toBe(true)
  20  |  await page.route("**/api/**",async route=>{
  21  |  const request=route.request()
  22  |  const response=await route.fetch({url:url+new URL(request.url()).pathname+new URL(request.url()).search,headers:{...await request.allHeaders(),origin:"http://127.0.0.1:4173","sec-fetch-site":"same-origin"}})
  23  |  await route.fulfill({response})
  24  |  })
  25  |  await page.goto("/register")
  26  |  await field("Business name").fill("Harbor Clinic")
  27  |  await field("Email address").fill(randomUUID()+"@example.com")
  28  |  const password=randomUUID()
  29  |  await field("Password").fill(password)
  30  |  await field("Confirm password").fill(password)
  31  |  await field("Business timezone").fill("UTC")
  32  |  await button("Create account").click()
  33  |  await button("Continue to setup").click()
  34  |  await navigate("settings")
  35  |  await field("Business phone").fill("+12025550111")
  36  |  await button("Save changes").first().click()
  37  |  await done()
  38  |  await field("Business policies").fill("Please cancel at least one day in advance.")
  39  |  await button("Save changes").last().click()
  40  |  await done()
  41  |  await navigate("hours")
  42  |  for(const name of ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"])await field(name).check()
  43  |  await button("Save changes").click()
  44  |  await done()
  45  |  await navigate("services")
  46  |  await field("Service name").fill("Consultation")
  47  |  await button("Add service").click()
  48  |  await button("Edit Consultation").click()
  49  |  await field("Price in cents (optional)").fill("5000")
  50  |  await button("Save changes").click()
  51  |  await expect(page.getByText(/5000 cents/)).toBeVisible()
  52  |  await capture("services")
  53  |  await navigate("staff")
  54  |  await field("Staff name").fill("Casey")
  55  |  await field("Limit to selected services").check()
  56  |  await field("Consultation").check()
  57  |  await button("Add staff member").click()
  58  |  await expect(button("Edit Casey")).toBeVisible()
  59  |  await capture("staff")
  60  |  await navigate("knowledge")
  61  |  await page.locator('input[type="file"]').setInputFiles({name:"policy.txt",mimeType:"text/plain",buffer:Buffer.from("Our office has free parking.")})
  62  |  await button("Upload document").click()
  63  |  await done()
  64  |  await navigate("onboarding")
  65  |  await button("Send verification code").click()
  66  |  await done()
  67  |  await field("Digit 1 of 6").fill("123456")
  68  |  await button("Verify phone").click()
  69  |  await done()
  70  |  await button("Activate receptionist").click()
  71  |  await done()
  72  |  await capture("onboarding")
  73  |  await navigate("studio")
  74  |  await page.getByRole("checkbox",{name:/test conversation can change/}).check()
  75  |  await button("Start test conversation").click()
  76  |  await field("Message").fill("I want to speak with a human")
  77  |  await button("Send message").click()
  78  |  await expect(page.getByText(/recorded a callback/)).toBeVisible()
  79  |  await navigate("customers")
  80  |  await button("Add customer").click()
  81  |  await field("Customer name").fill("Sam Lee")
  82  |  await field("Phone (international format)").fill("+12025550112")
  83  |  await button("Create customer").click()
  84  |  await button("View Sam Lee").click()
  85  |  await field("Notes").fill("Prefers mornings")
  86  |  await button("Save changes").click()
  87  |  await expect(button("View Sam Lee")).toBeVisible()
  88  |  await capture("customers")
  89  |  await navigate("appointments")
  90  |  await button("Book appointment").click()
  91  |  const day=new Date(Date.now()+3*86400000).toISOString().slice(0,10)
  92  |  await field("Appointment date").fill(day)
> 93  |  await field("Available time").selectOption({index:1})
      |                                ^ Error: locator.selectOption: Test timeout of 100000ms exceeded.
  94  |  await field("Customer name").fill("Sam Lee")
  95  |  await field("Customer phone").fill("+12025550112")
  96  |  await button("Confirm booking").click()
  97  |  await done()
  98  |  await button("List").click()
  99  |  await capture("appointments")
  100 |  await button("Reschedule").click()
  101 |  await field("Appointment date").fill(day)
  102 |  await field("Available time").selectOption({index:3})
  103 |  await button("Confirm reschedule").click()
  104 |  await done()
  105 |  await button("Cancel").click()
  106 |  await page.getByRole("dialog").getByRole("button",{name:/Cancel appointment/}).click()
  107 |  await done()
  108 |  await navigate("escalations")
  109 |  await button("View escalation #1").click()
  110 |  await field("Assigned staff").selectOption({label:"Casey"})
  111 |  await done()
  112 |  await button("Resolve escalation").click()
  113 |  await done()
  114 |  await capture("escalations")
  115 |  await navigate("analytics")
  116 |  await field("Call source").selectOption("simulation")
  117 |  await expect(page.getByText(/1 calls ·/)).toBeVisible()
  118 |  await capture("analytics")
  119 |  await navigate("calls")
  120 |  await page.getByRole("link",{name:"View call 1"}).click()
  121 |  await capture("transcript")
  122 |  await button("Delete transcript").click()
  123 |  await page.getByRole("dialog").getByRole("button",{name:"Delete transcript"}).click()
  124 |  await expect(page.getByText("Transcript deleted or expired")).toBeVisible()
  125 |  await button("Account menu").click()
  126 |  await page.getByRole("menuitem",{name:"Sign out",exact:true}).click()
  127 |  await button("Logout").click()
  128 |  await expect(page).toHaveURL(/login$/)
  129 |  expect(errors).toEqual([])
  130 |  }finally{server.kill()}
  131 | })
  132 | 
```