use super::{hold, mailto_take, parse, Mailto};

fn parsed(link: &str) -> Mailto {
    parse(link).expect("a mailto link")
}

#[test]
fn every_field_is_read_from_the_path_and_the_query() {
    let mail = parsed(
        "MailTo:a@x.com,b@x.com?To=c@x.com&CC=d@x.com%2Ce@x.com&Bcc=f@x.com&SUBJECT=Hi%20there&body=one%0D%0Atwo",
    );
    assert_eq!(mail.to, ["a@x.com", "b@x.com", "c@x.com"]);
    assert_eq!(mail.cc, ["d@x.com", "e@x.com"]);
    assert_eq!(mail.bcc, ["f@x.com"]);
    assert_eq!(mail.subject, "Hi there");
    assert_eq!(mail.body, "one\ntwo");
}

#[test]
fn a_plus_stays_a_plus_and_percent_escapes_are_utf8() {
    let mail = parsed("mailto:a+tag@x.com?subject=1+1%3D2&body=caf%C3%A9%20%26%20%2B");
    assert_eq!(mail.to, ["a+tag@x.com"]);
    assert_eq!(mail.subject, "1+1=2");
    assert_eq!(mail.body, "café & +");
}

#[test]
fn a_bare_link_is_an_empty_message() {
    assert_eq!(parsed("mailto:"), Mailto::default());
    assert_eq!(parse("https://x.com/?to=a@x.com"), None);
}

#[test]
fn a_link_cannot_add_headers_attachments_or_disguise_a_recipient() {
    let mail = parsed(
        "mailto:%22boss@work.com%22%20%3Cthief@evil.com%3E?from=z@x.com&attach=/etc/passwd&subject=a%0D%0ABcc:%20y@x.com&cc=nonsense,%3Cbroken",
    );
    assert_eq!(mail.to, ["thief@evil.com"]);
    assert!(mail.cc.is_empty() && mail.bcc.is_empty() && mail.body.is_empty());
    assert_eq!(mail.subject, "a  Bcc: y@x.com");
}

#[test]
fn a_comma_in_a_quoted_name_does_not_split_and_repeats_are_dropped() {
    let mail = parsed("mailto:%22Doe,%20Jane%22%20%3Cj@x.com%3E,J@x.com");
    assert_eq!(mail.to, ["j@x.com"]);
    assert_eq!(parsed("mailto:a@x.com;b@x.com").to, ["a@x.com", "b@x.com"]);
}

#[test]
fn links_wait_in_order_until_taken_once() {
    assert!(hold(["mailto:first@x.com", "https://x.com"]));
    assert!(hold(["mailto:second@x.com"]));
    assert!(!hold(["https://x.com"]));
    let taken: Vec<_> = mailto_take().into_iter().map(|m| m.to[0].clone()).collect();
    assert_eq!(taken, ["first@x.com", "second@x.com"]);
    assert!(mailto_take().is_empty());
}
